import { watch, type Ref, type WatchSource } from "vue";

const GLIDE_MS = 260;

/**
 * Glides `el`'s height when `source` changes what is inside it (e.g. a Pray Together call card
 * appearing or disappearing in the tray panel), instead of letting the floating card jump.
 */
export function useHeightGlide(el: Ref<HTMLElement | null | undefined>, source: WatchSource) {
  let from = 0;
  let cleanup: (() => void) | undefined;

  watch(source, () => void (from = el.value?.offsetHeight ?? 0), { flush: "pre" });
  watch(
    source,
    () => {
      const node = el.value;
      if (!node || typeof node.getBoundingClientRect !== "function") return;
      cleanup?.();
      const to = node.offsetHeight;
      if (!from || !to || from === to) return;
      if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return;

      Object.assign(node.style, { height: `${from}px`, overflow: "hidden" });
      // Reading layout commits the old height so the new one transitions smoothly from it.
      void node.offsetHeight;
      Object.assign(node.style, { transition: `height ${GLIDE_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`, height: `${to}px` });

      const onEnd = (e: TransitionEvent) => e.target === node && e.propertyName === "height" && cleanup?.();
      const timer = setTimeout(() => cleanup?.(), GLIDE_MS + 120);
      node.addEventListener("transitionend", onEnd);
      cleanup = () => {
        clearTimeout(timer);
        node.removeEventListener("transitionend", onEnd);
        Object.assign(node.style, { height: "", overflow: "", transition: "" });
        cleanup = undefined;
      };
    },
    { flush: "post" },
  );
}
