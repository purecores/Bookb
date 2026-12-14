export interface DrawerController {
  open(): void;
  close(): void;
}

export function initNavigationDrawer(
  drawer: HTMLDialogElement | null,
  openBtn: HTMLButtonElement | null,
  closeBtn: HTMLButtonElement | null
): DrawerController {
  if (!drawer || !openBtn || !closeBtn) {
    return { open() {}, close() {} };
  }

  const scroller = drawer.querySelector<HTMLElement>(".Drawer-scroller");
  const sheet = drawer.querySelector<HTMLElement>(".Drawer-sheet");
  if (!scroller || !sheet) {
    return { open() {}, close() {} };
  }

  async function open(): Promise<void> {
    if (drawer!.open) return;
    drawer!.showModal();

    if (!CSS.supports("scroll-initial-target", "nearest")) {
      scroller!.scrollTo({ left: scroller!.offsetWidth, behavior: "instant" });
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );
    }

    scroller!.scrollTo({ left: 0, behavior: "auto" });
  }

  function close(): void {
    if (!drawer!.open) return;
    scroller!.scrollTo({ left: scroller!.offsetWidth, behavior: "auto" });
  }

  function onDrawerOpened(): void {
    openBtn!.setAttribute("aria-expanded", "true");
  }

  function onDrawerClosed(): void {
    if (drawer!.open) {
      drawer!.close();
    }
    openBtn!.setAttribute("aria-expanded", "false");
  }

  const visibleThreshold = Math.min(0.01, 1 / Math.max(window.innerWidth, 320));
  const observer = new IntersectionObserver(
    (entries) => {
      const entry = entries.at(-1);
      if (!entry) return;
      if (entry.intersectionRatio < visibleThreshold) onDrawerClosed();
      if (entry.intersectionRatio >= 0.99) onDrawerOpened();
    },
    { root: drawer, threshold: [visibleThreshold, 1] }
  );
  observer.observe(sheet);

  if (!CSS.supports("animation-timeline: scroll()")) {
    scroller.addEventListener(
      "scroll",
      () => {
        const width = sheet.offsetWidth || 1;
        const ratio = Math.max(0, Math.min(1, 1 - scroller.scrollLeft / width));
        drawer.style.setProperty("--drawer-backdrop", ratio.toFixed(3));
      },
      { passive: true }
    );
  }

  openBtn.addEventListener("click", () => {
    void open();
  });

  closeBtn.addEventListener("click", () => {
    close();
  });

  drawer.addEventListener("click", (event) => {
    if (!sheet.contains(event.target as Node)) {
      close();
    }
  });

  drawer.addEventListener("cancel", (event) => {
    if (event.cancelable) {
      event.preventDefault();
      close();
    }
  });

  return { open, close };
}
