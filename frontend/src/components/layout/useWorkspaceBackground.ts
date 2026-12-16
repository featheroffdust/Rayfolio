import { useEffect, useState } from "react";

const STORE = "images";
const KEY = "wallpaper";
const VISIBILITY_KEY = "rayfolio.wallpaper.visibility.v1";
const DEFAULT_VISIBILITY = 65;

// Store the image as a blob, separate from the backend library and layout data.
async function wallpaperFile(file?: Blob | null): Promise<Blob | null> {
  const databases = await indexedDB.databases?.().catch(() => []);
  const hasDatabase = (name: string) => databases?.some(db => db.name === name);
  const database = !hasDatabase("rayfolio.appearance") && hasDatabase("researchmind.appearance")
    ? "researchmind.appearance"
    : "rayfolio.appearance";
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(database, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, file === undefined ? "readonly" : "readwrite");
      const images = tx.objectStore(STORE);
      const read = file === undefined ? images.get(KEY) : null;
      if (file === null) images.delete(KEY);
      else if (file) images.put(file, KEY);
      tx.oncomplete = () => resolve(read?.result ?? file ?? null);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}

function initialVisibility() {
  try {
    const level = Number(localStorage.getItem(VISIBILITY_KEY) ??
      localStorage.getItem("researchmind.wallpaper.visibility.v1"));
    if (level >= 10 && level <= 100) return level;
  } catch {
    // Some browsers block persistent storage.
  }
  return DEFAULT_VISIBILITY;
}

export function useWorkspaceBackground() {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [visibility, setVisibility] = useState(initialVisibility);

  useEffect(() => {
    let disposed = false;
    wallpaperFile()
      .then((image) => {
        if (!disposed && image) setUrl(URL.createObjectURL(image));
      })
      .catch(() => {
        if (!disposed) setError("无法读取本地背景图，请检查浏览器存储权限。");
      })
      .finally(() => {
        if (!disposed) setBusy(false);
      });
    return () => { disposed = true; };
  }, []);

  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
  }, [url]);

  function changeVisibility(value: number) {
    setVisibility(value);
    try {
      localStorage.setItem(VISIBILITY_KEY, String(value));
    } catch {
      setError("当前浏览器无法保存可见度，本次设置仅在当前页面生效。");
    }
  }

  async function changeImage(file: File | null) {
    if (busy) return;
    setError("");
    if (file && !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setError("请选择 JPG、PNG 或 WebP 格式的图片。");
      return;
    }
    if (file && file.size > 20 * 1024 * 1024) {
      setError("图片超过 20 MB，请选择较小的图片。");
      return;
    }
    setBusy(true);
    const next = file ? URL.createObjectURL(file) : "";
    try {
      if (file) {
        const image = new Image();
        image.src = next;
        await image.decode();
      }
      await wallpaperFile(file);
      setUrl(next);
      if (!file) changeVisibility(DEFAULT_VISIBILITY);
    } catch (err) {
      if (next) URL.revokeObjectURL(next);
      setError(err instanceof DOMException && err.name === "EncodingError"
        ? "图片无法读取，请换一张图片。"
        : "背景设置保存失败，请检查浏览器存储权限和可用空间。");
    } finally {
      setBusy(false);
    }
  }

  return { url, visibility, busy, error, changeImage, changeVisibility };
}

export type WorkspaceBackground = ReturnType<typeof useWorkspaceBackground>;
