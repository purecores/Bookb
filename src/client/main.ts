import type { BookmarkDataset, BookmarkFolder, BookmarkItem, IconMap } from "../shared/types";
import { initThemeToggle } from "./theme";
import { initNavigationDrawer, type DrawerController } from "./drawer";
import { exportDatasetToNetscapeHtml, parseNetscapeHtmlInBrowser } from "./parser";

type SmartViewId = "all" | "toolbar" | "pinned" | "recent";
type ActiveScope = { type: "smart"; id: SmartViewId } | { type: "folder"; id: string };
type SortMode = "default" | "title" | "recent" | "domain";
type ViewMode = "grid" | "list";

const STORAGE_PINS = "bookb:pins:v1";
const STORAGE_RECENT = "bookb:recent:v1";
const STORAGE_VIEW = "bookb:view:v1";
const STORAGE_CUSTOM_DATA = "bookb:custom-dataset:v1";

const MONOGRAM_COLORS = [
  "#1D4ED8",
  "#0F766E",
  "#4338CA",
  "#B45309",
  "#BE123C",
  "#0369A1",
  "#6D28D9",
  "#047857",
];

interface AppState {
  dataset: BookmarkDataset | null;
  iconMap: IconMap;
  folderById: Map<string, BookmarkFolder>;
  descendantsCache: Map<string, Set<string>>;
  searchIndex: Map<string, string>;
  scope: ActiveScope;
  query: string;
  sort: SortMode;
  viewMode: ViewMode;
  expandedFolders: Set<string>;
  pinnedUrls: Set<string>;
  recentUrls: string[];
  isCustomData: boolean;
}

const state: AppState = {
  dataset: null,
  iconMap: {},
  folderById: new Map(),
  descendantsCache: new Map(),
  searchIndex: new Map(),
  scope: { type: "smart", id: "all" },
  query: "",
  sort: "default",
  viewMode: readStoredView(),
  expandedFolders: new Set<string>(),
  pinnedUrls: readStoredSet(STORAGE_PINS),
  recentUrls: readStoredList(STORAGE_RECENT),
  isCustomData: false,
};

let drawerCtrl: DrawerController = { open() {}, close() {} };
let toastTimer: number | null = null;
let renderFrame = 0;

function readStoredView(): ViewMode {
  try {
    return localStorage.getItem(STORAGE_VIEW) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

function readStoredSet(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((x) => typeof x === "string")) : new Set();
  } catch {
    return new Set();
  }
}

function readStoredList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function persistPins(): void {
  try {
    localStorage.setItem(STORAGE_PINS, JSON.stringify([...state.pinnedUrls]));
  } catch {
    // Ignore storage quota errors
  }
}

function persistRecent(): void {
  try {
    localStorage.setItem(STORAGE_RECENT, JSON.stringify(state.recentUrls));
  } catch {
    // Ignore storage quota errors
  }
}

function showToast(message: string): void {
  const toast = document.getElementById("toast");
  if (!toast) return;
  toast.textContent = message;
  toast.hidden = false;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 2200);
}

function hashString(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

function getMonogram(item: BookmarkItem): { letter: string; color: string } {
  const source = item.title.trim() || item.host || "?";
  const match = source.match(/[A-Za-z0-9\u4e00-\u9fff]/);
  const letter = (match ? match[0] : source[0] || "?").toUpperCase();
  const color = MONOGRAM_COLORS[hashString(item.host || item.title) % MONOGRAM_COLORS.length];
  return { letter, color };
}

function buildIndexes(dataset: BookmarkDataset): void {
  state.folderById = new Map(dataset.folders.map((f) => [f.id, f]));
  state.descendantsCache = new Map();
  state.searchIndex = new Map();

  for (const folder of dataset.folders) {
    const set = new Set<string>();
    const queue = [folder.id];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (set.has(current)) continue;
      set.add(current);
      const node = state.folderById.get(current);
      if (node) {
        for (const childId of node.childrenIds) queue.push(childId);
      }
    }
    state.descendantsCache.set(folder.id, set);
  }

  for (const item of dataset.items) {
    const folder = state.folderById.get(item.folderId);
    const folderLabel = folder ? folder.path.join(" ") : "";
    const text = `${item.title} ${item.description ?? ""} ${item.host} ${item.url} ${folderLabel}`.toLowerCase();
    state.searchIndex.set(item.id, text);
  }

  // Expand top-level folders with children by default for immediate discoverability
  state.expandedFolders = new Set<string>();
  const root = state.folderById.get(dataset.rootFolderId);
  if (root) {
    for (const childId of root.childrenIds) {
      const child = state.folderById.get(childId);
      if (child && child.childrenIds.length > 0 && child.name !== "Archive") {
        state.expandedFolders.add(child.id);
      }
    }
    // Expand Archive so GitHub / GitHub Stars are directly visible
    const archive = dataset.folders.find((f) => f.parentId === root.id && f.name === "Archive");
    if (archive) state.expandedFolders.add(archive.id);
  }
}

function getSmartViewCount(id: SmartViewId): number {
  const dataset = state.dataset;
  if (!dataset) return 0;
  if (id === "all") return dataset.items.length;
  if (id === "toolbar") {
    return dataset.items.filter((i) => i.folderId === dataset.rootFolderId).length;
  }
  if (id === "pinned") {
    return dataset.items.filter((i) => state.pinnedUrls.has(i.url)).length;
  }
  if (id === "recent") {
    const byUrl = new Set(dataset.items.map((i) => i.url));
    return state.recentUrls.filter((u) => byUrl.has(u)).length;
  }
  return 0;
}

function getScopedItems(): BookmarkItem[] {
  const dataset = state.dataset;
  if (!dataset) return [];

  let list: BookmarkItem[];
  if (state.scope.type === "smart") {
    switch (state.scope.id) {
      case "all":
        list = dataset.items;
        break;
      case "toolbar":
        list = dataset.items.filter((i) => i.folderId === dataset.rootFolderId);
        break;
      case "pinned":
        list = dataset.items.filter((i) => state.pinnedUrls.has(i.url));
        break;
      case "recent": {
        const map = new Map(dataset.items.map((i) => [i.url, i]));
        list = state.recentUrls.map((u) => map.get(u)).filter((x): x is BookmarkItem => Boolean(x));
        break;
      }
    }
  } else {
    const allowed = state.descendantsCache.get(state.scope.id);
    list = allowed ? dataset.items.filter((i) => allowed.has(i.folderId)) : [];
  }

  const trimmed = state.query.trim().toLowerCase();
  if (trimmed) {
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    list = list.filter((item) => {
      const hay = state.searchIndex.get(item.id) || "";
      return tokens.every((tok) => hay.includes(tok));
    });
  }

  if (state.sort === "default") {
    return list;
  }

  const sorted = [...list];
  if (state.sort === "title") {
    sorted.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
  } else if (state.sort === "recent") {
    sorted.sort((a, b) => (b.addDate || 0) - (a.addDate || 0));
  } else if (state.sort === "domain") {
    sorted.sort((a, b) => a.host.localeCompare(b.host) || a.title.localeCompare(b.title, "zh-CN"));
  }
  return sorted;
}

function createSvgIcon(pathD: string, size = 15): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = pathD;
  return svg;
}

const ICONS = {
  all: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  toolbar: '<path d="M5 4h14v16l-7-4.5L5 20V4z"/>',
  pinned: '<path d="M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/>',
  recent: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  starOutline: '<path d="M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/>',
  starFilled: '<path fill="currentColor" d="M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/>',
};

function renderNavInto(container: HTMLElement, closeDrawerOnSelect: boolean): void {
  const dataset = state.dataset;
  if (!dataset) return;

  const frag = document.createDocumentFragment();

  // Smart views section
  const smartSection = document.createElement("div");
  smartSection.className = "NavSection";

  const smartLabel = document.createElement("p");
  smartLabel.className = "NavSection-label";
  smartLabel.textContent = "视图";
  smartSection.appendChild(smartLabel);

  const smartList = document.createElement("ul");
  smartList.className = "NavList";

  const smartItems: Array<{ id: SmartViewId; label: string; icon: string }> = [
    { id: "all", label: "全部书签", icon: ICONS.all },
    { id: "toolbar", label: "书签栏直达", icon: ICONS.toolbar },
    { id: "pinned", label: "已置顶", icon: ICONS.pinned },
    { id: "recent", label: "最近打开", icon: ICONS.recent },
  ];

  for (const entry of smartItems) {
    const li = document.createElement("li");
    const row = document.createElement("div");
    const isActive = state.scope.type === "smart" && state.scope.id === entry.id;
    row.className = `NavItem-row${isActive ? " is-active" : ""}`;

    const spacer = document.createElement("span");
    spacer.className = "NavItem-spacer";
    row.appendChild(spacer);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "NavItem-btn";
    if (isActive) btn.setAttribute("aria-current", "page");

    const icon = createSvgIcon(entry.icon, 15);
    icon.classList.add("NavItem-icon");
    btn.appendChild(icon);

    const labelSpan = document.createElement("span");
    labelSpan.className = "NavItem-label";
    labelSpan.textContent = entry.label;
    btn.appendChild(labelSpan);

    const countSpan = document.createElement("span");
    countSpan.className = "NavItem-count";
    countSpan.textContent = String(getSmartViewCount(entry.id));
    btn.appendChild(countSpan);

    btn.addEventListener("click", () => {
      selectScope({ type: "smart", id: entry.id }, closeDrawerOnSelect);
    });

    row.appendChild(btn);
    li.appendChild(row);
    smartList.appendChild(li);
  }

  smartSection.appendChild(smartList);
  frag.appendChild(smartSection);

  // Folder hierarchy section
  const folderSection = document.createElement("div");
  folderSection.className = "NavSection";

  const folderLabel = document.createElement("p");
  folderLabel.className = "NavSection-label";
  folderLabel.textContent = "文件夹";
  folderSection.appendChild(folderLabel);

  const rootFolder = state.folderById.get(dataset.rootFolderId);
  const topIds = rootFolder
    ? [...rootFolder.childrenIds].sort((a, b) => {
        const fa = state.folderById.get(a)?.name ?? "";
        const fb = state.folderById.get(b)?.name ?? "";
        const order = (n: string) => (n === "AI" ? 0 : n === "Study" ? 1 : n === "SAC" ? 2 : n === "Archive" ? 9 : 5);
        return order(fa) - order(fb);
      })
    : [];

  function buildFolderList(ids: string[], isNested = false): HTMLUListElement {
    const ul = document.createElement("ul");
    ul.className = isNested ? "NavChildren" : "NavList";

    for (const id of ids) {
      const folder = state.folderById.get(id);
      if (!folder) continue;
      const hasChildren = folder.childrenIds.length > 0;
      const isExpanded = state.expandedFolders.has(folder.id);
      const isActive = state.scope.type === "folder" && state.scope.id === folder.id;

      const li = document.createElement("li");
      const row = document.createElement("div");
      row.className = `NavItem-row${isActive ? " is-active" : ""}`;

      if (hasChildren) {
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "NavItem-toggle";
        toggle.setAttribute("aria-expanded", String(isExpanded));
        toggle.setAttribute("aria-label", `${isExpanded ? "收起" : "展开"} ${folder.name}`);
        toggle.appendChild(createSvgIcon(ICONS.chevron, 14));
        toggle.addEventListener("click", (e) => {
          e.stopPropagation();
          if (state.expandedFolders.has(folder.id)) {
            state.expandedFolders.delete(folder.id);
          } else {
            state.expandedFolders.add(folder.id);
          }
          renderNavigation();
        });
        row.appendChild(toggle);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "NavItem-spacer";
        row.appendChild(spacer);
      }

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "NavItem-btn";
      if (isActive) btn.setAttribute("aria-current", "page");

      const icon = createSvgIcon(ICONS.folder, 15);
      icon.classList.add("NavItem-icon");
      btn.appendChild(icon);

      const labelSpan = document.createElement("span");
      labelSpan.className = "NavItem-label";
      labelSpan.textContent = folder.name;
      btn.appendChild(labelSpan);

      const countSpan = document.createElement("span");
      countSpan.className = "NavItem-count";
      countSpan.textContent = String(folder.totalCount);
      btn.appendChild(countSpan);

      btn.addEventListener("click", () => {
        if (hasChildren && !state.expandedFolders.has(folder.id)) {
          state.expandedFolders.add(folder.id);
        }
        selectScope({ type: "folder", id: folder.id }, closeDrawerOnSelect);
      });

      row.appendChild(btn);
      li.appendChild(row);

      if (hasChildren) {
        const subUl = buildFolderList(folder.childrenIds, true);
        subUl.hidden = !isExpanded;
        li.appendChild(subUl);
      }

      ul.appendChild(li);
    }

    return ul;
  }

  folderSection.appendChild(buildFolderList(topIds));
  frag.appendChild(folderSection);

  container.replaceChildren(frag);
}

function renderQuickRail(): void {
  const rail = document.getElementById("quick-rail");
  const dataset = state.dataset;
  if (!rail || !dataset) return;

  const frag = document.createDocumentFragment();

  const pills: Array<{ label: string; count: number; scope: ActiveScope }> = [
    { label: "全部", count: dataset.items.length, scope: { type: "smart", id: "all" } },
    { label: "书签栏", count: getSmartViewCount("toolbar"), scope: { type: "smart", id: "toolbar" } },
  ];

  const pinCount = getSmartViewCount("pinned");
  if (pinCount > 0) {
    pills.push({ label: "已置顶", count: pinCount, scope: { type: "smart", id: "pinned" } });
  }

  // Add top-level daily collections first, then GitHub / GitHub Stars
  const root = state.folderById.get(dataset.rootFolderId);
  if (root) {
    const orderedTop = [...root.childrenIds].sort((a, b) => {
      const fa = state.folderById.get(a)?.name ?? "";
      const fb = state.folderById.get(b)?.name ?? "";
      const order = (n: string) => (n === "AI" ? 0 : n === "Study" ? 1 : n === "SAC" ? 2 : n === "Archive" ? 9 : 5);
      return order(fa) - order(fb);
    });
    for (const childId of orderedTop) {
      const child = state.folderById.get(childId);
      if (!child) continue;
      if (child.name === "Archive") {
        for (const grandId of child.childrenIds) {
          const grand = state.folderById.get(grandId);
          if (grand && (grand.name === "GitHub" || grand.name === "GitHub Stars")) {
            pills.push({ label: grand.name, count: grand.totalCount, scope: { type: "folder", id: grand.id } });
          }
        }
      } else {
        pills.push({ label: child.name, count: child.totalCount, scope: { type: "folder", id: child.id } });
      }
    }
  }

  for (const pill of pills) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "QuickRail-item";
    const isActive =
      pill.scope.type === state.scope.type && pill.scope.id === state.scope.id;
    if (isActive) btn.setAttribute("aria-current", "page");

    btn.textContent = pill.label;
    const count = document.createElement("span");
    count.className = "QuickRail-count";
    count.textContent = String(pill.count);
    btn.appendChild(count);

    btn.addEventListener("click", () => {
      selectScope(pill.scope, false);
    });
    frag.appendChild(btn);
  }

  rail.replaceChildren(frag);
}

function renderNavigation(): void {
  const desktop = document.getElementById("desktop-nav");
  const mobile = document.getElementById("mobile-nav");
  if (desktop) renderNavInto(desktop, false);
  if (mobile) renderNavInto(mobile, true);
  renderQuickRail();
}

function appendHighlightedText(container: HTMLElement, text: string, tokens: string[]): void {
  if (tokens.length === 0) {
    container.textContent = text;
    return;
  }
  const escaped = tokens
    .filter((t) => t.length >= 1)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (escaped.length === 0) {
    container.textContent = text;
    return;
  }
  const regex = new RegExp(`(${escaped.join("|")})`, "gi");
  const parts = text.split(regex);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 1) {
      const mark = document.createElement("mark");
      mark.className = "SearchHit";
      mark.textContent = part;
      container.appendChild(mark);
    } else {
      container.appendChild(document.createTextNode(part));
    }
  }
}

const GITHUB_SVG =
  '<svg class="BookmarkCard-favicon" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.05 11.05 0 0 1 5.8 0c2.21-1.49 3.18-1.18 3.18-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.69 5.39-5.26 5.68.41.36.78 1.06.78 2.14 0 1.55-.01 2.8-.01 3.18 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z"/></svg>';

function createIconNode(item: BookmarkItem): HTMLElement {
  const wrap = document.createElement("span");
  wrap.className = "BookmarkCard-iconWrap";

  if (item.host === "github.com") {
    wrap.classList.add("is-brand-svg");
    wrap.innerHTML = GITHUB_SVG;
    return wrap;
  }

  const { letter, color } = getMonogram(item);
  const monogram = document.createElement("span");
  monogram.className = "BookmarkCard-monogram";
  monogram.style.setProperty("--monogram-fg", color);
  monogram.textContent = letter;

  const embedded = item.iconId ? state.iconMap[item.iconId] : undefined;
  if (embedded) {
    const img = document.createElement("img");
    img.className = "BookmarkCard-favicon";
    img.src = embedded;
    img.alt = "";
    img.width = 18;
    img.height = 18;
    img.decoding = "async";
    img.addEventListener("error", () => {
      wrap.classList.remove("has-favicon");
      wrap.replaceChildren(monogram);
    });
    wrap.classList.add("has-favicon");
    wrap.appendChild(img);
    return wrap;
  }

  // If embedded icon hasn't hydrated yet, mark element so lazy hydration swaps it in
  if (item.iconId) {
    wrap.dataset.iconId = item.iconId;
    wrap.appendChild(monogram);
    return wrap;
  }

  // For public hosts without embedded icon, use edge-cached Worker icon proxy lazily
  if (!item.isLocal && item.host && item.host.includes(".")) {
    const img = document.createElement("img");
    img.className = "BookmarkCard-favicon";
    img.src = `/api/icon?host=${encodeURIComponent(item.host)}`;
    img.alt = "";
    img.width = 18;
    img.height = 18;
    img.loading = "lazy";
    img.decoding = "async";
    img.addEventListener("load", () => {
      wrap.classList.add("has-favicon");
    });
    img.addEventListener("error", () => {
      wrap.classList.remove("has-favicon");
      wrap.replaceChildren(monogram);
    });
    wrap.appendChild(img);
    return wrap;
  }

  wrap.appendChild(monogram);
  return wrap;
}

function createBookmarkCard(
  item: BookmarkItem,
  tokens: string[],
  showFolderPath: boolean
): HTMLElement {
  const isPinned = state.pinnedUrls.has(item.url);

  const card = document.createElement("article");
  card.className = `BookmarkCard${isPinned ? " has-pin" : ""}`;

  const link = document.createElement("a");
  link.className = "BookmarkCard-link";
  link.href = item.url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.addEventListener("click", () => {
    recordRecentVisit(item.url);
  });

  link.appendChild(createIconNode(item));

  const body = document.createElement("div");
  body.className = "BookmarkCard-body";

  const titleEl = document.createElement("span");
  titleEl.className = "BookmarkCard-title";
  titleEl.title = item.description ? `${item.title} - ${item.description}` : item.title;
  appendHighlightedText(titleEl, item.title, tokens);
  body.appendChild(titleEl);

  if (item.description) {
    const descEl = document.createElement("span");
    descEl.className = "BookmarkCard-desc";
    descEl.title = item.description;
    appendHighlightedText(descEl, item.description, tokens);
    body.appendChild(descEl);
  }

  const meta = document.createElement("div");
  meta.className = "BookmarkCard-meta";

  const hostSpan = document.createElement("span");
  hostSpan.className = "BookmarkCard-host";
  appendHighlightedText(hostSpan, item.host || item.url, tokens);
  meta.appendChild(hostSpan);

  if (showFolderPath) {
    const folder = state.folderById.get(item.folderId);
    if (folder) {
      const folderSpan = document.createElement("span");
      folderSpan.className = "BookmarkCard-folder";
      folderSpan.textContent = `· ${folder.name}`;
      meta.appendChild(folderSpan);
    }
  }

  body.appendChild(meta);
  link.appendChild(body);
  card.appendChild(link);

  // Actions
  const actions = document.createElement("div");
  actions.className = "BookmarkCard-actions";

  const pinBtn = document.createElement("button");
  pinBtn.type = "button";
  pinBtn.className = `CardActionBtn${isPinned ? " is-pinned" : ""}`;
  pinBtn.title = isPinned ? "取消置顶" : "置顶书签";
  pinBtn.setAttribute("aria-label", isPinned ? `取消置顶 ${item.title}` : `置顶 ${item.title}`);
  pinBtn.setAttribute("aria-pressed", String(isPinned));
  pinBtn.appendChild(createSvgIcon(isPinned ? ICONS.starFilled : ICONS.starOutline, 15));
  pinBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    togglePin(item.url, item.title);
  });

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "CardActionBtn";
  copyBtn.title = "复制链接";
  copyBtn.setAttribute("aria-label", `复制 ${item.title} 的链接`);
  copyBtn.appendChild(createSvgIcon(ICONS.copy, 15));
  copyBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(item.url);
      showToast("已复制链接");
    } catch {
      showToast("复制失败，请手动复制");
    }
  });

  actions.appendChild(pinBtn);
  actions.appendChild(copyBtn);
  card.appendChild(actions);

  return card;
}

function recordRecentVisit(url: string): void {
  state.recentUrls = [url, ...state.recentUrls.filter((u) => u !== url)].slice(0, 30);
  persistRecent();
  // Refresh sidebar counts cleanly without disrupting active scroll
  renderNavigation();
}

function togglePin(url: string, title: string): void {
  if (state.pinnedUrls.has(url)) {
    state.pinnedUrls.delete(url);
    showToast(`已取消置顶「${title}」`);
  } else {
    state.pinnedUrls.add(url);
    showToast(`已置顶「${title}」`);
  }
  persistPins();
  renderNavigation();
  scheduleContentRender();
}

function renderBreadcrumbs(): void {
  const nav = document.getElementById("breadcrumbs");
  if (!nav) return;

  if (state.scope.type !== "folder") {
    nav.hidden = true;
    nav.replaceChildren();
    return;
  }

  const folder = state.folderById.get(state.scope.id);
  if (!folder) {
    nav.hidden = true;
    return;
  }

  // Build ancestor chain
  const chain: BookmarkFolder[] = [];
  let cursor: BookmarkFolder | undefined = folder;
  while (cursor) {
    chain.unshift(cursor);
    cursor = cursor.parentId ? state.folderById.get(cursor.parentId) : undefined;
  }

  const frag = document.createDocumentFragment();

  const homeBtn = document.createElement("button");
  homeBtn.type = "button";
  homeBtn.className = "Breadcrumbs-btn";
  homeBtn.textContent = "全部书签";
  homeBtn.addEventListener("click", () => selectScope({ type: "smart", id: "all" }, false));
  frag.appendChild(homeBtn);

  for (let i = 0; i < chain.length; i++) {
    const node = chain[i];
    // Skip root "书签栏" wrapper since "全部书签" is already first
    if (node.parentId === null) continue;

    const sep = document.createElement("span");
    sep.textContent = "/";
    sep.setAttribute("aria-hidden", "true");
    frag.appendChild(sep);

    if (i === chain.length - 1) {
      const current = document.createElement("span");
      current.className = "Breadcrumbs-current";
      current.textContent = node.name;
      frag.appendChild(current);
    } else {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "Breadcrumbs-btn";
      btn.textContent = node.name;
      btn.addEventListener("click", () => selectScope({ type: "folder", id: node.id }, false));
      frag.appendChild(btn);
    }
  }

  nav.replaceChildren(frag);
  nav.hidden = false;
}

function updateHeaderTitle(matchCount: number): void {
  const titleEl = document.getElementById("view-title");
  const subEl = document.getElementById("view-subtitle");
  if (!titleEl || !subEl || !state.dataset) return;

  let title = "全部书签";
  if (state.scope.type === "smart") {
    const map: Record<SmartViewId, string> = {
      all: "全部书签",
      toolbar: "书签栏直达",
      pinned: "已置顶",
      recent: "最近打开",
    };
    title = map[state.scope.id];
  } else {
    title = state.folderById.get(state.scope.id)?.name ?? "文件夹";
  }

  titleEl.textContent = title;

  if (state.query.trim()) {
    subEl.textContent = `搜索 “${state.query.trim()}” 找到 ${matchCount} 条结果`;
  } else if (state.scope.type === "smart" && state.scope.id === "all") {
    const { totalBookmarks, totalFolders, uniqueDomains } = state.dataset.stats;
    subEl.textContent = `共 ${totalBookmarks} 条书签 · ${totalFolders} 个目录 · ${uniqueDomains} 个独立域名`;
  } else {
    subEl.textContent = `共 ${matchCount} 条书签`;
  }
}

function renderContent(): void {
  const root = document.getElementById("bookmark-root");
  if (!root || !state.dataset) return;

  const items = getScopedItems();
  const tokens = state.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  updateHeaderTitle(items.length);
  renderBreadcrumbs();

  if (items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "EmptyState";

    const h = document.createElement("h2");
    h.className = "EmptyState-title";
    h.textContent = state.query.trim()
      ? "没有找到匹配的书签"
      : state.scope.type === "smart" && state.scope.id === "pinned"
      ? "还没有置顶的书签"
      : state.scope.type === "smart" && state.scope.id === "recent"
      ? "暂无最近访问记录"
      : "当前分类下暂无书签";

    const p = document.createElement("p");
    p.className = "EmptyState-desc";
    p.textContent = state.query.trim()
      ? "试试更简短的关键词，或切换回“全部书签”重新搜索。"
      : "点击任意书签右侧的星标即可将其置顶到常用列表。";

    empty.appendChild(h);
    empty.appendChild(p);

    if (state.query.trim() || state.scope.type !== "smart" || state.scope.id !== "all") {
      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "PrimaryBtn";
      resetBtn.textContent = "查看全部书签";
      resetBtn.addEventListener("click", () => {
        clearSearch();
        selectScope({ type: "smart", id: "all" }, false);
      });
      empty.appendChild(resetBtn);
    }

    root.replaceChildren(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  const isFlatMode =
    Boolean(state.query.trim()) ||
    state.sort !== "default" ||
    (state.scope.type === "smart" && state.scope.id !== "all");

  if (isFlatMode) {
    const grid = document.createElement("div");
    grid.className = `BookmarkGrid${state.viewMode === "list" ? " is-list" : ""}`;
    for (const item of items) {
      grid.appendChild(createBookmarkCard(item, tokens, true));
    }
    frag.appendChild(grid);
    root.replaceChildren(frag);
    return;
  }

  // Group items by folder, prioritizing daily-use folders before Archive in "all" view
  const groups = new Map<string, BookmarkItem[]>();
  for (const item of items) {
    const arr = groups.get(item.folderId);
    if (arr) {
      arr.push(item);
    } else {
      groups.set(item.folderId, [item]);
    }
  }

  const orderedEntries = [...groups.entries()];
  if (state.scope.type === "smart" && state.scope.id === "all") {
    const rootId = state.dataset.rootFolderId;
    const rankFolder = (folderId: string): number => {
      if (folderId === rootId) return 0;
      const folder = state.folderById.get(folderId);
      if (!folder) return 99;
      const top = folder.path[1] || "";
      if (top === "AI") return 1;
      if (top === "Study") return 2;
      if (top === "SAC") return 3;
      if (top === "Archive") return 10;
      return 5;
    };
    orderedEntries.sort((a, b) => rankFolder(a[0]) - rankFolder(b[0]));
  }

  let sectionIndex = 0;
  for (const [folderId, groupItems] of orderedEntries) {
    const folder = state.folderById.get(folderId);
    const section = document.createElement("section");
    // Apply content-visibility: auto ONLY to sections below the initial fold (MWG guideline)
    section.className = `FolderSection${sectionIndex >= 2 ? " is-deferred" : ""}`;

    const header = document.createElement("div");
    header.className = "FolderSection-header";

    const titleGroup = document.createElement("div");
    titleGroup.className = "FolderSection-titleGroup";

    const h2 = document.createElement("h2");
    h2.className = "FolderSection-title";
    h2.textContent = folder ? folder.name : "未分类";
    titleGroup.appendChild(h2);

    if (folder && folder.path.length > 2) {
      const parentTrail = document.createElement("span");
      parentTrail.className = "FolderSection-parent";
      parentTrail.textContent = folder.path.slice(1, -1).join(" / ");
      titleGroup.appendChild(parentTrail);
    }

    const count = document.createElement("span");
    count.className = "FolderSection-count";
    count.textContent = `${groupItems.length} 项`;

    header.appendChild(titleGroup);
    header.appendChild(count);
    section.appendChild(header);

    const grid = document.createElement("div");
    grid.className = `BookmarkGrid${state.viewMode === "list" ? " is-list" : ""}`;
    for (const item of groupItems) {
      grid.appendChild(createBookmarkCard(item, tokens, false));
    }
    section.appendChild(grid);

    frag.appendChild(section);
    sectionIndex++;
  }

  root.replaceChildren(frag);
}

function scheduleContentRender(): void {
  if (renderFrame) cancelAnimationFrame(renderFrame);
  renderFrame = requestAnimationFrame(() => {
    renderFrame = 0;
    renderContent();
  });
}

function hydrateDeferredIcons(): void {
  const placeholders = document.querySelectorAll<HTMLElement>("[data-icon-id]");
  for (const wrap of placeholders) {
    const id = wrap.dataset.iconId;
    if (!id) continue;
    const src = state.iconMap[id];
    if (!src) continue;
    const img = document.createElement("img");
    img.className = "BookmarkCard-favicon";
    img.src = src;
    img.alt = "";
    img.width = 18;
    img.height = 18;
    img.decoding = "async";
    wrap.removeAttribute("data-icon-id");
    wrap.classList.add("has-favicon");
    wrap.replaceChildren(img);
  }
}

function selectScope(scope: ActiveScope, closeMobileDrawer: boolean): void {
  state.scope = scope;
  const hash = scope.type === "smart" ? `#${scope.id}` : `#folder/${scope.id}`;
  if (window.location.hash !== hash) {
    history.replaceState(null, "", hash);
  }
  renderNavigation();
  renderContent();
  window.scrollTo({ top: 0, behavior: "auto" });
  if (closeMobileDrawer) {
    drawerCtrl.close();
  }
}

function clearSearch(): void {
  const input = document.getElementById("search-input") as HTMLInputElement | null;
  const clearBtn = document.getElementById("search-clear") as HTMLButtonElement | null;
  const hint = document.getElementById("search-hint");
  state.query = "";
  if (input) input.value = "";
  if (clearBtn) clearBtn.hidden = true;
  if (hint) hint.style.display = "";
}

function updateDataModalSummary(): void {
  const summary = document.getElementById("data-summary");
  const resetBtn = document.getElementById("reset-local-data");
  if (!summary || !state.dataset) return;
  const { totalBookmarks, totalFolders } = state.dataset.stats;
  const modeLabel = state.isCustomData ? "本地导入预览" : "已部署快照";
  summary.textContent = `${modeLabel} · ${state.dataset.sourceFile}（${totalBookmarks} 条书签，${totalFolders} 个目录）`;
  if (resetBtn) {
    resetBtn.hidden = !state.isCustomData;
  }
}

function parseInitialHash(): ActiveScope {
  const raw = window.location.hash.replace(/^#/, "");
  if (raw === "all" || raw === "toolbar" || raw === "pinned" || raw === "recent") {
    return { type: "smart", id: raw };
  }
  if (raw.startsWith("folder/")) {
    const folderId = raw.slice("folder/".length);
    if (state.folderById.has(folderId)) {
      return { type: "folder", id: folderId };
    }
  }
  return { type: "smart", id: "all" };
}

function downloadTextFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function loadDefaultDataset(): Promise<void> {
  const res = await fetch("/data/bookmarks.json");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const dataset = (await res.json()) as BookmarkDataset;
  state.dataset = dataset;
  state.isCustomData = false;
  buildIndexes(dataset);
  state.scope = parseInitialHash();

  const searchInput = document.getElementById("search-input") as HTMLInputElement | null;
  if (searchInput) {
    searchInput.placeholder = `搜索 ${dataset.stats.totalBookmarks} 条书签、域名或描述…`;
  }

  renderNavigation();
  renderContent();
  updateDataModalSummary();

  // Lazily fetch deduplicated embedded icons after first render
  const loadIcons = async () => {
    try {
      const iconRes = await fetch("/data/icons.json");
      if (!iconRes.ok) return;
      state.iconMap = (await iconRes.json()) as IconMap;
      hydrateDeferredIcons();
    } catch {
      // Fallback monograms remain intact
    }
  };

  const idleWin = window as Window & { requestIdleCallback?: (cb: () => void) => number };
  if (typeof idleWin.requestIdleCallback === "function") {
    idleWin.requestIdleCallback(() => void loadIcons());
  } else {
    globalThis.setTimeout(() => void loadIcons(), 80);
  }
}

function tryLoadCustomDatasetFromStorage(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOM_DATA);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { dataset: BookmarkDataset; iconMap: IconMap };
    if (!parsed?.dataset?.items) return false;
    state.dataset = parsed.dataset;
    state.iconMap = parsed.iconMap || {};
    state.isCustomData = true;
    buildIndexes(parsed.dataset);
    state.scope = parseInitialHash();
    renderNavigation();
    renderContent();
    updateDataModalSummary();
    return true;
  } catch {
    return false;
  }
}

function wireEvents(): void {
  // Brand Home
  document.getElementById("brand-home")?.addEventListener("click", (e) => {
    e.preventDefault();
    clearSearch();
    selectScope({ type: "smart", id: "all" }, false);
  });

  // Search input
  const searchInput = document.getElementById("search-input") as HTMLInputElement | null;
  const clearBtn = document.getElementById("search-clear") as HTMLButtonElement | null;
  const searchHint = document.getElementById("search-hint");

  searchInput?.addEventListener("input", () => {
    state.query = searchInput.value;
    const hasText = state.query.length > 0;
    if (clearBtn) clearBtn.hidden = !hasText;
    if (searchHint) searchHint.style.display = hasText ? "none" : "";
    scheduleContentRender();
  });

  clearBtn?.addEventListener("click", () => {
    clearSearch();
    searchInput?.focus();
    scheduleContentRender();
  });

  // Global keyboard shortcuts: `/` or `Ctrl/Cmd+K` focuses search, `Escape` clears
  document.addEventListener("keydown", (event) => {
    const target = event.target as HTMLElement | null;
    const isTyping =
      target?.tagName === "INPUT" ||
      target?.tagName === "TEXTAREA" ||
      target?.tagName === "SELECT" ||
      target?.isContentEditable;

    if ((event.key === "k" || event.key === "K") && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      searchInput?.focus();
      searchInput?.select();
      return;
    }

    if (event.key === "/" && !isTyping && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      searchInput?.focus();
      return;
    }

    if (event.key === "Escape" && document.activeElement === searchInput && state.query) {
      event.preventDefault();
      clearSearch();
      scheduleContentRender();
    }
  });

  // View mode segmented control
  const radios = document.querySelectorAll<HTMLInputElement>('input[name="view-mode"]');
  for (const radio of radios) {
    radio.checked = radio.value === state.viewMode;
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      state.viewMode = radio.value === "list" ? "list" : "grid";
      try {
        localStorage.setItem(STORAGE_VIEW, state.viewMode);
      } catch {
        // Ignore
      }
      renderContent();
    });
  }

  // Sort select
  const sortSelect = document.getElementById("sort-select") as HTMLSelectElement | null;
  sortSelect?.addEventListener("change", () => {
    const val = sortSelect.value;
    state.sort =
      val === "title" || val === "recent" || val === "domain" ? val : "default";
    renderContent();
  });

  // Data Import / Export Modal
  const modal = document.getElementById("data-modal") as HTMLDialogElement | null;
  document.getElementById("data-modal-open")?.addEventListener("click", () => {
    updateDataModalSummary();
    modal?.showModal();
  });
  document.getElementById("data-modal-close")?.addEventListener("click", () => {
    modal?.close();
  });
  modal?.addEventListener("click", (event) => {
    if (event.target === modal) modal.close();
  });

  // File import
  const fileInput = document.getElementById("import-file-input") as HTMLInputElement | null;
  fileInput?.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseNetscapeHtmlInBrowser(text, file.name);
      if (parsed.dataset.items.length === 0) {
        showToast("未在文件中解析到有效书签");
        return;
      }
      state.dataset = parsed.dataset;
      state.iconMap = parsed.iconMap;
      state.isCustomData = true;
      buildIndexes(parsed.dataset);
      state.scope = { type: "smart", id: "all" };
      try {
        localStorage.setItem(
          STORAGE_CUSTOM_DATA,
          JSON.stringify({ dataset: parsed.dataset, iconMap: {} })
        );
      } catch {
        // Large exports stay in memory for current session
      }
      renderNavigation();
      renderContent();
      updateDataModalSummary();
      modal?.close();
      showToast(`已导入 ${parsed.dataset.items.length} 条书签（本地预览）`);
    } catch {
      showToast("解析书签文件失败");
    } finally {
      fileInput.value = "";
    }
  });

  document.getElementById("reset-local-data")?.addEventListener("click", async () => {
    try {
      localStorage.removeItem(STORAGE_CUSTOM_DATA);
    } catch {
      // Ignore
    }
    await loadDefaultDataset();
    modal?.close();
    showToast("已恢复为已部署书签");
  });

  document.getElementById("export-html-btn")?.addEventListener("click", () => {
    if (!state.dataset) return;
    const html = exportDatasetToNetscapeHtml(state.dataset, state.iconMap);
    downloadTextFile("bookb-bookmarks.html", html, "text/html;charset=utf-8");
    showToast("已导出 Netscape HTML 书签");
  });

  document.getElementById("export-json-btn")?.addEventListener("click", () => {
    if (!state.dataset) return;
    const json = JSON.stringify(state.dataset, null, 2);
    downloadTextFile("bookb-bookmarks.json", json, "application/json;charset=utf-8");
    showToast("已导出 JSON 书签数据");
  });
}

async function bootstrap(): Promise<void> {
  initThemeToggle(document.getElementById("theme-toggle") as HTMLButtonElement | null);
  drawerCtrl = initNavigationDrawer(
    document.getElementById("nav-drawer") as HTMLDialogElement | null,
    document.getElementById("drawer-open") as HTMLButtonElement | null,
    document.getElementById("drawer-close") as HTMLButtonElement | null
  );
  wireEvents();

  if (!tryLoadCustomDatasetFromStorage()) {
    try {
      await loadDefaultDataset();
    } catch (err) {
      const root = document.getElementById("bookmark-root");
      if (root) {
        root.innerHTML = `<div class="EmptyState"><h2 class="EmptyState-title">书签数据加载失败</h2><p class="EmptyState-desc">${
          err instanceof Error ? err.message : "请刷新页面重试"
        }</p></div>`;
      }
    }
  }
}

void bootstrap();
