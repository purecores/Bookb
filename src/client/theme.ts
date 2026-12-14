const STORAGE_KEY = "color-scheme";
const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");

function getMeta(): HTMLMetaElement | null {
  return document.querySelector('meta[name="color-scheme"]');
}

function getStored(): "light" | "dark" | null {
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    return val === "light" || val === "dark" ? val : null;
  } catch {
    return null;
  }
}

function applyScheme(stored: "light" | "dark" | null): void {
  const meta = getMeta();
  if (meta) {
    meta.content = stored ?? "light dark";
  }
}

function getSystemScheme(): "light" | "dark" {
  return darkMedia.matches ? "dark" : "light";
}

export function initThemeToggle(button: HTMLButtonElement | null): void {
  if (!button) return;

  applyScheme(getStored());

  button.addEventListener("click", () => {
    const stored = getStored();
    const system = getSystemScheme();
    const currentRendered = stored ?? system;
    const target: "light" | "dark" = currentRendered === "dark" ? "light" : "dark";

    let nextStored: "light" | "dark" | null;
    if (target === system) {
      nextStored = null;
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        // Ignore storage errors (e.g. private mode restrictions)
      }
    } else {
      nextStored = target;
      try {
        localStorage.setItem(STORAGE_KEY, target);
      } catch {
        // Ignore storage errors
      }
    }

    applyScheme(nextStored);
  });

  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY) {
      const val = event.newValue === "light" || event.newValue === "dark" ? event.newValue : null;
      applyScheme(val);
    }
  });
}
