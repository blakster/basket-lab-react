import "@testing-library/jest-dom/vitest";

// Node 25+ ships a global localStorage that is inert without
// --localstorage-file and replaces jsdom's Storage.
function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key) {
      map.delete(key);
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
  };
}

const memoryStorage = createMemoryStorage();
const browserWindow = typeof window === "undefined" ? null : window;
for (const target of [globalThis, ...(browserWindow ? [browserWindow] : [])]) {
  Object.defineProperty(target, "localStorage", {
    configurable: true,
    value: memoryStorage,
  });
}

if (browserWindow && !browserWindow.matchMedia) {
  Object.defineProperty(browserWindow, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return false;
      },
    }),
  });
}
