//! Menu-bar / system-tray popover and title, handled in Rust.
//!
//! Click handling, popover placement and the menu-bar countdown all live here rather
//! than in the main window's JavaScript: the main window is usually hidden while the
//! tray is used, so macOS throttles/suspends its WKWebView (which used to stall both
//! clicks and countdown updates until the app was reopened). On macOS the popover is
//! an NSPanel that joins every Space — including full-screen ones — without activating
//! the app or switching Spaces.
//!
//! Placement on macOS is done in AppKit points, not through Tauri's "physical"
//! positions: there, each screen's pixels are its points × its own scale, so with
//! a Retina and a non-Retina display the pixel spaces overlap and a physical
//! position doesn't name one spot (see `geometry::unscale_anchor`).

mod clock;
mod geometry;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Rect, WebviewWindow};
#[cfg(not(target_os = "macos"))]
use tauri::{PhysicalPosition, PhysicalSize, Position, Size};

pub use clock::TrayPrayer;

pub const TRAY_ID: &str = "meeqat-tray";
const POPOVER: &str = "tray";
const EVT_SHOW: &str = "meeqat:tray:show";
const EVT_HIDE: &str = "meeqat:tray:hide";
const EVT_OPEN_SETTINGS: &str = "meeqat:open-settings";
/// The drawn floating card's logical width; the transparent host window adds `PAD_X` either side
/// for its CSS drop shadow.
const PANEL_W: f64 = 344.0;
const PAD_X: f64 = 24.0;
/// Steady logical height of the transparent host window: fits the orbit, prayers, optional Pray
/// Together call card, footer, and the 44 px bottom shadow gutter without native window resizes.
const STEADY_H: f64 = 560.0;
/// The visible card never touches a screen edge.
const SCREEN_MARGIN: f64 = 8.0;
/// Wait for the webview's compositor exit animation (120 ms) before ordering the native window out.
const EXIT_MS: u64 = 140;
/// Pressing the tray icon while the popover is open can blur it (hiding it) before
/// the press is delivered. A popover hidden this recently still counts as open for
/// that press, so the click closes it instead of reopening it.
const REOPEN_GUARD: Duration = Duration::from_millis(300);
/// Re-check the wall clock at least this often so sleep/wake and clock jumps are
/// reflected in the menu-bar title promptly.
const CLOCK_MAX_WAIT: Duration = Duration::from_secs(15);
/// Windows can report a spurious blur right after an undecorated window is shown.
#[cfg(not(target_os = "macos"))]
const BLUR_GRACE: Duration = Duration::from_millis(300);

static VISIBLE: AtomicBool = AtomicBool::new(false);
/// Incremented on every show and hide so a delayed native hide behind an exit animation is
/// cancelled if the user reopens the panel before `EXIT_MS` elapses.
static GEN: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowEvent {
    pub edge: geometry::Edge,
    pub origin_x: f64,
}

#[derive(Default)]
struct PopoverState {
    last_auto_hide: Option<Instant>,
    last_show: Option<Instant>,
    last_show_event: Option<ShowEvent>,
    /// The tray icon was pressed while the popover was open: releasing closes it.
    press_closes: bool,
}

#[derive(Default)]
struct ClockState {
    entries: Vec<TrayPrayer>,
    offset_ms: i64,
    generation: u64,
}

/// Rolling multi-day prayer schedule for the menu-bar countdown thread.
pub struct TrayClock(Arc<(Mutex<ClockState>, Condvar)>);

/// Latest tray data (prayer times, dates, place) from the main window. The popover
/// pulls it on load, so it never depends on catching a one-off event.
#[derive(Default)]
pub struct TraySnapshot(pub Mutex<Option<serde_json::Value>>);

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    app.manage(Mutex::new(PopoverState::default()));
    app.manage(TraySnapshot::default());

    let clock = Arc::new((Mutex::new(ClockState::default()), Condvar::new()));
    app.manage(TrayClock(clock.clone()));

    let popover = app
        .get_webview_window(POPOVER)
        .expect("tray window is declared in tauri.conf.json");

    #[cfg(target_os = "macos")]
    macos::make_panel(app, &popover)?;

    #[cfg(not(target_os = "macos"))]
    {
        let handle = app.clone();
        popover.on_window_event(move |event| {
            if let tauri::WindowEvent::Focused(false) = event {
                let recently_shown = handle
                    .state::<Mutex<PopoverState>>()
                    .lock()
                    .ok()
                    .and_then(|s| s.last_show)
                    .is_some_and(|t| t.elapsed() < BLUR_GRACE);
                if !recently_shown {
                    hide(&handle);
                }
            }
        });
    }

    let open = MenuItem::with_id(app, "open", "Open Meeqat", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Meeqat", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &settings, &PredefinedMenuItem::separator(app)?, &quit])?;

    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("Meeqat")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "settings" => open_main_section(app, Some("settings")),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button,
                button_state,
                rect,
                ..
            } = event
            {
                let app = tray.app_handle();
                match (button, button_state) {
                    #[cfg(target_os = "macos")]
                    (MouseButton::Right, MouseButtonState::Down) => {
                        macos::popup_context_menu_async(app);
                    }
                    #[cfg(not(target_os = "macos"))]
                    (MouseButton::Right, MouseButtonState::Down) => {
                        hide(app);
                    }
                    #[cfg(target_os = "macos")]
                    (MouseButton::Left, MouseButtonState::Down) if macos::is_control_click(app) => {
                        if let Ok(mut s) = app.state::<Mutex<PopoverState>>().lock() {
                            s.press_closes = true;
                        }
                        macos::popup_context_menu_async(app);
                    }
                    (MouseButton::Left, MouseButtonState::Down) => press(app),
                    (MouseButton::Left, MouseButtonState::Up) => release(app, rect),
                    _ => {}
                }
            }
        });

    // macOS shows a text title in the menu bar (the countdown); elsewhere an icon.
    #[cfg(target_os = "macos")]
    let builder = builder.title(clock::DEFAULT_TITLE);
    #[cfg(not(target_os = "macos"))]
    let builder = match app.default_window_icon() {
        Some(icon) => builder.icon(icon.clone()),
        None => builder,
    };

    let tray = builder.build(app)?;
    #[cfg(target_os = "macos")]
    macos::prepare_status_item(app, &tray);
    #[cfg(not(target_os = "macos"))]
    let _ = tray;

    spawn_clock(app.clone(), clock);
    Ok(())
}

fn spawn_clock(app: AppHandle, shared: Arc<(Mutex<ClockState>, Condvar)>) {
    std::thread::spawn(move || {
        let (lock, wake) = &*shared;
        let mut last_title = clock::DEFAULT_TITLE.to_string();

        loop {
            let (title, wait, seen_gen) = {
                let s = lock.lock().unwrap_or_else(|e| e.into_inner());
                let now = crate::notify::now_ms().saturating_add(s.offset_ms);
                let (title, wait) = clock::title_at(&s.entries, now);
                (title, wait, s.generation)
            };

            if title != last_title {
                if let Some(tray) = app.tray_by_id(TRAY_ID) {
                    #[cfg(target_os = "macos")]
                    let updated = tray.set_title(Some(&title)).is_ok();
                    #[cfg(not(target_os = "macos"))]
                    let updated = {
                        let tip = if title == clock::DEFAULT_TITLE {
                            title.clone()
                        } else {
                            format!("{} · {title}", clock::DEFAULT_TITLE)
                        };
                        let _ = tray.set_title(Some(&title));
                        tray.set_tooltip(Some(&tip)).is_ok()
                    };
                    if updated {
                        last_title = title;
                    }
                }
            }

            let s = lock.lock().unwrap_or_else(|e| e.into_inner());
            if s.generation != seen_gen {
                continue;
            }
            match wait {
                Some(d) => drop(wake.wait_timeout(s, d.min(CLOCK_MAX_WAIT))),
                None => drop(wake.wait(s)),
            }
        }
    });
}

fn recently_hidden(app: &AppHandle) -> bool {
    app.state::<Mutex<PopoverState>>()
        .lock()
        .ok()
        .and_then(|s| s.last_auto_hide)
        .is_some_and(|t| t.elapsed() < REOPEN_GUARD)
}

/// Mouse-down on the tray icon: decide now whether this click closes the popover,
/// so it doesn't matter how long the button is held before release.
fn press(app: &AppHandle) {
    let closes = is_visible(app) || recently_hidden(app);
    if let Ok(mut s) = app.state::<Mutex<PopoverState>>().lock() {
        s.press_closes = closes;
    }
}

/// Mouse-up on the tray icon: a click toggles the popover.
fn release(app: &AppHandle, rect: Rect) {
    let press_closes = app
        .state::<Mutex<PopoverState>>()
        .lock()
        .map(|mut s| std::mem::take(&mut s.press_closes))
        .unwrap_or(false);
    if is_visible(app) {
        hide(app);
    } else if !press_closes && !recently_hidden(app) {
        // `recently_hidden` covers a release that arrives without its press.
        show_at(app, rect);
    }
}

fn popover(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(POPOVER)
}

fn is_visible(_app: &AppHandle) -> bool {
    VISIBLE.load(Ordering::Acquire)
}

fn emit_show(app: &AppHandle, ev: ShowEvent) {
    if let Ok(mut s) = app.state::<Mutex<PopoverState>>().lock() {
        s.last_show_event = Some(ev);
    }
    let _ = app.emit_to(POPOVER, EVT_SHOW, ev);
}

fn show_at(app: &AppHandle, rect: Rect) {
    GEN.fetch_add(1, Ordering::AcqRel);
    VISIBLE.store(true, Ordering::Release);
    if let Ok(mut s) = app.state::<Mutex<PopoverState>>().lock() {
        s.last_show = Some(Instant::now());
    }
    if let Some(w) = popover(app) {
        let _ = w.set_ignore_cursor_events(false);
    }

    #[cfg(target_os = "macos")]
    macos::show_at(app, rect);
    #[cfg(not(target_os = "macos"))]
    if let Some(window) = popover(app) {
        let mut ev = ShowEvent {
            edge: geometry::Edge::Top,
            origin_x: PAD_X + PANEL_W / 2.0,
        };
        if let Some(placed) = placement(app, rect) {
            let r = placed.rect;
            let _ = window.set_size(PhysicalSize::new(r.w.round().max(1.0) as u32, r.h.round().max(1.0) as u32));
            let _ = window.set_position(PhysicalPosition::new(r.x.round() as i32, r.y.round() as i32));
            ev = ShowEvent {
                edge: placed.edge,
                origin_x: placed.origin_x,
            };
        }
        let _ = window.show();
        let _ = window.set_focus();
        emit_show(app, ev);
    }
}

/// Hide the popover (blur, Esc, outside click). Plays the webview's exit animation first,
/// then orders the native window out once `EXIT_MS` elapses (unless reopened in the meantime).
pub fn hide(app: &AppHandle) {
    if !VISIBLE.swap(false, Ordering::AcqRel) {
        return;
    }
    if let Ok(mut s) = app.state::<Mutex<PopoverState>>().lock() {
        s.last_auto_hide = Some(Instant::now());
    }
    let gen = GEN.fetch_add(1, Ordering::AcqRel) + 1;
    let _ = app.emit_to(POPOVER, EVT_HIDE, ());
    if let Some(w) = popover(app) {
        // Clicks pass through immediately while the card fades out.
        let _ = w.set_ignore_cursor_events(true);
    }

    let handle = app.clone();
    let _ = std::thread::Builder::new()
        .name("tray-panel-hide".into())
        .spawn(move || {
            std::thread::sleep(Duration::from_millis(EXIT_MS));
            if GEN.load(Ordering::Acquire) != gen {
                return;
            }
            let h = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if GEN.load(Ordering::Acquire) != gen {
                    return;
                }
                #[cfg(target_os = "macos")]
                macos::hide(&h);
                #[cfg(not(target_os = "macos"))]
                if let Some(w) = popover(&h) {
                    let _ = w.hide();
                }
            });
        });
}

pub fn show_main(app: &AppHandle) {
    hide(app);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
}

fn open_main_section(app: &AppHandle, section: Option<&str>) {
    show_main(app);
    if section == Some("settings") {
        let _ = app.emit_to("main", EVT_OPEN_SETTINGS, ());
    }
}

/// Where to put the transparent host window on Windows and Linux, whose monitors share one
/// physical-pixel space: under (or above) the clicked icon, on the monitor that contains it.
#[cfg(not(target_os = "macos"))]
fn placement(app: &AppHandle, rect: Rect) -> Option<geometry::PanelPlacement> {
    let monitors = app.available_monitors().ok()?;
    let mut anchor = rect_physical(&rect, &monitors);

    // Some platforms (notably Linux) report an empty rect: anchor to the cursor.
    if anchor == geometry::Rect::new(0.0, 0.0, 0.0, 0.0) {
        let cursor = app.cursor_position().ok()?;
        anchor = geometry::Rect::new(cursor.x, cursor.y, 0.0, 0.0);
    }

    let monitor = monitors
        .iter()
        .find(|m| monitor_rect(m).contains(anchor.center()))
        .or_else(|| monitors.first())?;

    let scale = monitor.scale_factor();
    let bounds = monitor_rect(monitor);
    let area = monitor.work_area();
    let work = geometry::Rect::new(
        area.position.x as f64,
        area.position.y as f64,
        area.size.width as f64,
        area.size.height as f64,
    );
    Some(geometry::place_panel(
        anchor,
        work,
        bounds,
        PANEL_W,
        PAD_X,
        STEADY_H,
        SCREEN_MARGIN,
        scale,
        false,
    ))
}

#[cfg(not(target_os = "macos"))]
fn monitor_rect(m: &tauri::Monitor) -> geometry::Rect {
    let (p, s) = (m.position(), m.size());
    geometry::Rect::new(p.x as f64, p.y as f64, s.width as f64, s.height as f64)
}

/// The tray rect in physical pixels. Tray events are normally physical already; a
/// logical rect is converted with the scale of the monitor it falls on.
#[cfg(not(target_os = "macos"))]
fn rect_physical(rect: &Rect, monitors: &[tauri::Monitor]) -> geometry::Rect {
    let scale_at = |x: f64, y: f64| {
        monitors
            .iter()
            .find(|m| {
                let s = m.scale_factor();
                monitor_rect(m).contains((x * s, y * s))
            })
            .map(|m| m.scale_factor())
            .unwrap_or(1.0)
    };
    let (x, y, pos_scale) = match rect.position {
        Position::Physical(p) => (p.x as f64, p.y as f64, 1.0),
        Position::Logical(p) => (p.x, p.y, scale_at(p.x, p.y)),
    };
    let (w, h) = match rect.size {
        Size::Physical(s) => (s.width as f64, s.height as f64),
        Size::Logical(s) => (s.width * pos_scale, s.height * pos_scale),
    };
    geometry::Rect::new(x * pos_scale, y * pos_scale, w, h)
}

#[tauri::command]
pub fn hide_tray_popover(app: AppHandle) {
    hide(&app);
}

/// Brings up the main window (optionally opening `"settings"`) and closes the tray popover.
#[tauri::command]
pub fn tray_open_app(app: AppHandle, section: Option<String>) {
    open_main_section(&app, section.as_deref());
}

/// If the panel was already opened before the tray webview finished hydrating, return its
/// current placement so it can reveal itself without waiting for another click.
#[tauri::command]
pub fn get_tray_placement(app: AppHandle) -> Option<ShowEvent> {
    if !VISIBLE.load(Ordering::Acquire) {
        return None;
    }
    app.state::<Mutex<PopoverState>>()
        .lock()
        .ok()
        .and_then(|s| s.last_show_event)
}

#[tauri::command]
pub fn set_tray_snapshot(app: AppHandle, state: tauri::State<'_, TraySnapshot>, payload: serde_json::Value) {
    if let Ok(mut s) = state.0.lock() {
        *s = Some(payload.clone());
    }
    let _ = app.emit_to(POPOVER, "meeqat:tray:snapshot", payload);
}

#[tauri::command]
pub fn get_tray_snapshot(state: tauri::State<'_, TraySnapshot>) -> Option<serde_json::Value> {
    state.0.lock().ok().and_then(|s| s.clone())
}

/// Replace the rolling prayer schedule used by the Rust menu-bar countdown thread.
#[tauri::command]
pub fn set_tray_schedule(
    state: tauri::State<'_, TrayClock>,
    mut entries: Vec<TrayPrayer>,
    offset_ms: Option<i64>,
) {
    entries.sort_by_key(|p| p.at_ms);
    let (lock, wake) = &*state.0;
    let mut s = lock.lock().unwrap_or_else(|e| e.into_inner());
    s.entries = entries;
    s.offset_ms = offset_ms.unwrap_or(0);
    s.generation = s.generation.wrapping_add(1);
    wake.notify_all();
}

#[cfg(target_os = "macos")]
mod macos {
    use std::sync::Mutex;

    use tauri::tray::TrayIcon;
    use tauri::{AppHandle, Manager, Rect, WebviewWindow};
    use tauri_nspanel::objc2_app_kit::{NSAutoresizingMaskOptions, NSColor, NSEventModifierFlags, NSMenu};
    use tauri_nspanel::{tauri_panel, CollectionBehavior, ManagerExt, PanelLevel, StyleMask, WebviewWindowExt};

    /// Detached status-item menu (only ever touched on the main thread).
    struct SendMenu(Retained<NSMenu>);
    unsafe impl Send for SendMenu {}

    struct DetachedTrayMenu(Mutex<Option<SendMenu>>);

    tauri_panel! {
        panel!(TrayPanel {
            config: {
                can_become_key_window: true,
                is_floating_panel: true
            }
        })

        panel_event!(TrayPanelEvents {
            window_did_resign_key(notification: &NSNotification) -> ()
        })
    }

    pub fn make_panel(app: &AppHandle, window: &WebviewWindow) -> tauri::Result<()> {
        let panel = window.to_panel::<TrayPanel>()?;

        // Above normal windows and full-screen apps, like a menu-bar extra.
        panel.set_level(PanelLevel::Status.value());
        // Never activates Meeqat (so macOS doesn't jump back to Meeqat's Space).
        let _ = panel.add_style_mask(StyleMask::empty().nonactivating_panel().into());
        // Shows on whichever Space is current, including another app's full screen.
        panel.set_collection_behavior(
            CollectionBehavior::new()
                .can_join_all_spaces()
                .full_screen_auxiliary()
                .into(),
        );

        // Transparent shadowless host window: the floating card inside the webview draws its own
        // rounded shape and drop shadow into the surrounding gutter.
        let ns_panel = panel.as_panel();
        ns_panel.setOpaque(false);
        ns_panel.setHasShadow(false);
        ns_panel.setBackgroundColor(Some(&NSColor::clearColor()));

        let handler = TrayPanelEvents::new();
        let handle = app.clone();
        handler.window_did_resign_key(move |_| super::hide(&handle));
        // The panel retains its handler (tauri-nspanel docs), so it outlives this scope.
        panel.set_event_handler(Some(handler.as_ref()));
        Ok(())
    }

    /// Work around tray-icon 0.24's permanently attached `NSStatusItem.menu`:
    ///
    /// On newer macOS releases, AppKit intercepts left-clicks whenever `statusItem.menu`
    /// is non-nil, swallowing `mouseDown:` / `mouseUp:` before `TrayTarget` sees them.
    /// Detach the menu here and attach it only while popping it up on right-click (the
    /// same fix tray-icon 0.25+ adopted). If a newer tray-icon already leaves it nil,
    /// this stores `None` and becomes a no-op.
    ///
    /// Also make `TrayTarget` auto-resize with its button so title-width changes never
    /// leave a dead click area on the right side of the menu-bar item.
    pub fn prepare_status_item(app: &AppHandle, tray: &TrayIcon) {
        let detached = tray
            .with_inner_tray_icon(|inner| {
                let mtm = MainThreadMarker::new()?;
                let si = inner.ns_status_item()?;
                if let Some(btn) = si.button(mtm) {
                    let mask = NSAutoresizingMaskOptions::ViewWidthSizable
                        | NSAutoresizingMaskOptions::ViewHeightSizable;
                    for subview in btn.subviews().iter() {
                        subview.setAutoresizingMask(mask);
                    }
                }
                let menu = si.menu(mtm).map(SendMenu);
                if menu.is_some() {
                    si.setMenu(None);
                }
                menu
            })
            .ok()
            .flatten();
        app.manage(DetachedTrayMenu(Mutex::new(detached)));
    }

    pub fn is_control_click(app: &AppHandle) -> bool {
        has_detached_menu(app) && NSEvent::modifierFlags_class().contains(NSEventModifierFlags::Control)
    }

    fn has_detached_menu(app: &AppHandle) -> bool {
        app.try_state::<DetachedTrayMenu>()
            .and_then(|s| s.0.lock().ok().map(|m| m.is_some()))
            .unwrap_or(false)
    }

    /// Show the detached context menu on the next main-loop turn (outside Tauri's
    /// `tray.event_listeners` lock, because `performClick:` runs a nested modal loop).
    pub fn popup_context_menu_async(app: &AppHandle) {
        if !has_detached_menu(app) {
            return;
        }
        super::hide(app);
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let h = handle.clone();
            let _ = handle.run_on_main_thread(move || show_context_menu(&h));
        });
    }

    fn show_context_menu(app: &AppHandle) {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let menu = app
            .try_state::<DetachedTrayMenu>()
            .and_then(|s| s.0.lock().ok().and_then(|m| m.as_ref().map(|sm| sm.0.clone())));
        let Some(menu) = menu else { return };

        let status_item = app.tray_by_id(super::TRAY_ID).and_then(|tray| {
            tray.with_inner_tray_icon(|inner| inner.ns_status_item().map(SendStatusItem))
                .ok()
                .flatten()
        });
        let Some(SendStatusItem(si)) = status_item else { return };

        if let Some(button) = si.button(mtm) {
            si.setMenu(Some(&menu));
            // SAFETY: running on the main thread with a valid NSStatusBarButton.
            unsafe { button.performClick(None) };
            si.setMenu(None);
        }
    }

    struct SendStatusItem(Retained<tauri_nspanel::objc2_app_kit::NSStatusItem>);
    unsafe impl Send for SendStatusItem {}

    pub fn show_at(app: &AppHandle, rect: Rect) {
        // AppKit is main-thread only. Tray events arrive there already.
        let Some(mtm) = MainThreadMarker::new() else {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || show_at(&handle, rect));
            return;
        };
        if let Ok(panel) = app.get_webview_panel(super::POPOVER) {
            // The status item's window, to tell which screen the click was on. It
            // follows the menu bar that was clicked.
            let status_item = app.tray_by_id(super::TRAY_ID).and_then(|tray| {
                tray.with_inner_tray_icon(|inner| {
                    let mtm = MainThreadMarker::new()?;
                    Some(inner.ns_status_item()?.button(mtm)?.window()?.frame())
                })
                .ok()
                .flatten()
            });
            let ev = place::under_icon(panel.as_panel(), rect, status_item, mtm).unwrap_or(super::ShowEvent {
                edge: super::geometry::Edge::Top,
                origin_x: super::PAD_X + super::PANEL_W / 2.0,
            });
            panel.show_and_make_key();
            super::emit_show(app, ev);
        }
    }

    pub fn hide(app: &AppHandle) {
        if let Ok(panel) = app.get_webview_panel(super::POPOVER) {
            panel.hide();
        }
    }

    /// Kept apart from the panel macro above, which imports AppKit names of its own.
    mod place {
        use tauri::{Position, Rect, Size};
        use tauri_nspanel::objc2::MainThreadMarker;
        use tauri_nspanel::objc2_app_kit::{NSEvent, NSScreen, NSWindow};
        use tauri_nspanel::{NSPoint, NSRect, NSSize};

        use crate::tray::geometry::{self, Screen};
        use crate::tray::{ShowEvent, PAD_X, PANEL_W, SCREEN_MARGIN, STEADY_H};

        /// Position and size the transparent host panel under the clicked menu-bar item in one
        /// atomic AppKit frame update, entirely in global point space (flipped to y-down for
        /// `geometry`), so mixed-DPI screens never distort placement.
        pub fn under_icon(panel: &NSWindow, rect: Rect, status_item: Option<NSRect>, mtm: MainThreadMarker) -> Option<ShowEvent> {
            let ns_screens = NSScreen::screens(mtm);
            // AppKit's y axis points up from the bottom of the primary screen — the one
            // at the origin, and the one the tray event's y is measured down from.
            let primary_height = ns_screens
                .iter()
                .find(|s| s.frame().origin.x == 0.0 && s.frame().origin.y == 0.0)
                .or_else(|| ns_screens.firstObject())
                .map(|s| s.frame().size.height)?;
            let flip = |r: NSRect| {
                let top = primary_height - (r.origin.y + r.size.height);
                geometry::Rect::new(r.origin.x, top, r.size.width, r.size.height)
            };
            let screens: Vec<Screen> = ns_screens
                .iter()
                .map(|s| Screen {
                    frame: flip(s.frame()),
                    work: flip(s.visibleFrame()),
                    scale: s.backingScaleFactor(),
                })
                .collect();

            let mouse = NSEvent::mouseLocation();
            let cursor = (mouse.x, primary_height - mouse.y);
            let hints: Vec<_> = status_item.map(|r| flip(r).center()).into_iter().chain([cursor]).collect();
            let anchor = match (rect.position, rect.size) {
                (Position::Physical(p), Size::Physical(s)) => geometry::unscale_anchor(
                    geometry::Rect::new(p.x as f64, p.y as f64, s.width as f64, s.height as f64),
                    &hints,
                    &screens,
                ),
                _ => None,
            };
            // No usable rect: hang the popover from the cursor instead.
            let (anchor, screen) = anchor.unwrap_or_else(|| {
                let under_cursor = screens.iter().position(|s| s.frame.contains(cursor));
                (geometry::Rect::new(cursor.0, cursor.1, 0.0, 0.0), under_cursor.unwrap_or(0))
            });
            let screen = screens.get(screen)?;

            let placed = geometry::place_panel(
                anchor,
                screen.work,
                screen.frame,
                PANEL_W,
                PAD_X,
                STEADY_H,
                SCREEN_MARGIN,
                1.0,
                true,
            );
            let r = placed.rect;
            let frame = NSRect::new(
                NSPoint::new(r.x, primary_height - (r.y + r.h)),
                NSSize::new(r.w, r.h),
            );
            panel.setFrame_display(frame, true);
            Some(ShowEvent {
                edge: placed.edge,
                origin_x: placed.origin_x,
            })
        }
    }
}
