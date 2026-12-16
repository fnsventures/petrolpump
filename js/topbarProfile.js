/* global supabaseClient, AppCache, AppError, AppConfig, safeAppReturnPath, createRequestGuard, getAvatarInitial, clearAllCaches, clearApiCaches, formatEmailLocalLabel, invalidateUserRoleCache, normalizeEmail */

/**
 * Topbar profile: avatar upload / resize / remove (user-avatars bucket) and signed URL cache.
 * Loaded before auth.js.
 */

const AVATAR_BUCKET = "user-avatars";
/** Original file limit; the upload itself is resized to AVATAR_MAX_PX first. */
const MAX_AVATAR_BYTES = 10 * 1024 * 1024;
const AVATAR_MAX_PX = 256;
const AVATAR_SIGNED_TTL_S = 3600;
const AVATAR_SIGNED_CACHE_KEY = "bpf_avatar_signed";
const AVATAR_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function closeTopbarProfilePanel() {
  document.getElementById("topbar-profile-panel")?.setAttribute("hidden", "");
}

function avatarStorageFolder(email) {
  return normalizeEmail(email).replace(/[^a-z0-9._-]/g, "_");
}

function avatarExtensionFromFile(file) {
  if (file.type === "image/png") return "png";
  if (file.type === "image/webp") return "webp";
  return "jpg";
}

function storagePathFromPublicUrl(bucket, url) {
  const marker = `/object/public/${bucket}/`;
  const i = String(url || "").indexOf(marker);
  if (i < 0) return "";
  return decodeURIComponent(String(url).slice(i + marker.length).split("?")[0]);
}

/** Reuse one signed link per path until near expiry, so the browser's HTTP cache serves the photo. */
function readCachedSignedAvatar(path) {
  try {
    const entry = JSON.parse(sessionStorage.getItem(AVATAR_SIGNED_CACHE_KEY) || "null");
    if (entry?.path === path && entry.expiresAt - Date.now() > 5 * 60 * 1000) return entry.signedUrl;
  } catch {
    /* storage blocked */
  }
  return "";
}

function clearSignedAvatarCache() {
  try {
    sessionStorage.removeItem(AVATAR_SIGNED_CACHE_KEY);
  } catch {
    /* storage blocked */
  }
}

async function signedAvatarUrl(url) {
  if (!url || !window.supabaseClient) return url || "";
  const path = String(url).startsWith("http") ? storagePathFromPublicUrl(AVATAR_BUCKET, url) : String(url);
  if (!path) return url;
  const cached = readCachedSignedAvatar(path);
  if (cached) return cached;
  const { data, error } = await window.supabaseClient.storage
    .from(AVATAR_BUCKET)
    .createSignedUrl(path, AVATAR_SIGNED_TTL_S);
  if (error || !data?.signedUrl) return String(url).startsWith("http") ? url : "";
  try {
    sessionStorage.setItem(
      AVATAR_SIGNED_CACHE_KEY,
      JSON.stringify({ path, signedUrl: data.signedUrl, expiresAt: Date.now() + AVATAR_SIGNED_TTL_S * 1000 })
    );
  } catch {
    /* storage blocked */
  }
  return data.signedUrl;
}

/** Square-crop and shrink to AVATAR_MAX_PX; WebP where supported, else JPEG. Falls back to the original. */
async function resizeAvatarFile(file) {
  if (typeof createImageBitmap !== "function") return file;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }
  const side = Math.min(bitmap.width, bitmap.height);
  const size = Math.min(AVATAR_MAX_PX, side);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return file;
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  bitmap.close?.();
  const toBlob = (type) => new Promise((resolve) => canvas.toBlob(resolve, type, 0.85));
  let blob = await toBlob("image/webp");
  if (!blob || blob.type !== "image/webp") blob = await toBlob("image/jpeg");
  if (!blob || !AVATAR_MIME_TYPES.has(blob.type) || blob.size >= file.size) return file;
  return blob;
}

function applyTopbarAvatarDisplay(avatarUrl, labelSource) {
  const toggle = document.getElementById("topbar-user-menu-toggle");
  let photo = document.getElementById("topbar-user-photo");
  const initials = document.getElementById("topbar-user-initials");
  const removeBtn = document.getElementById("topbar-avatar-remove");
  if (!initials || !toggle) return;

  const initial =
    typeof getAvatarInitial === "function"
      ? getAvatarInitial(labelSource)
      : String(labelSource ?? "?").charAt(0).toUpperCase();

  if (avatarUrl) {
    if (!photo) {
      photo = document.createElement("img");
      photo.id = "topbar-user-photo";
      photo.className = "topbar-user-photo";
      photo.alt = "";
      (initials.parentElement || toggle).insertBefore(photo, initials);
    }
    photo.src = avatarUrl.startsWith("http") ? avatarUrl : "";
    void signedAvatarUrl(avatarUrl).then((next) => {
      if (next && photo.isConnected) photo.src = next;
    });
    photo.classList.remove("hidden");
    initials.classList.add("hidden");
    removeBtn?.classList.remove("hidden");
  } else {
    if (photo) {
      photo.classList.add("hidden");
      photo.removeAttribute("src");
    }
    initials.textContent = initial || "?";
    initials.classList.remove("hidden");
    removeBtn?.classList.add("hidden");
  }
}

function setProfilePanelStatus(message, type = "") {
  const status = document.getElementById("topbar-avatar-status");
  if (!status) return;
  if (!message) {
    status.textContent = "";
    status.className = "topbar-profile-status hidden";
    return;
  }
  status.textContent = message;
  status.className = `topbar-profile-status${type ? ` is-${type}` : ""}`;
  status.classList.remove("hidden");
}

async function uploadUserAvatar(file, session) {
  if (!session?.user?.email) throw new Error("Not signed in");
  if (!AVATAR_MIME_TYPES.has(file.type)) {
    throw new Error("Use a JPG, PNG, or WebP image.");
  }
  if (file.size > MAX_AVATAR_BYTES) {
    throw new Error("Image must be 10 MB or smaller.");
  }

  const image = await resizeAvatarFile(file);
  if (image.size > 2 * 1024 * 1024) throw new Error("Could not shrink this image. Use one under 2 MB.");
  const folder = avatarStorageFolder(session.user.email);
  const ext = avatarExtensionFromFile(image);
  const path = `${folder}/avatar.${ext}`;

  const { error: uploadError } = await supabaseClient.storage
    .from(AVATAR_BUCKET)
    .upload(path, image, { upsert: true, contentType: image.type, cacheControl: "3600" });

  if (uploadError) throw uploadError;
  clearSignedAvatarCache();
  // Drop an older photo saved under a different extension.
  void supabaseClient.storage
    .from(AVATAR_BUCKET)
    .remove(["jpg", "png", "webp"].filter((e) => e !== ext).map((e) => `${folder}/avatar.${e}`));

  const publicUrl = path;

  const { error: rpcError } = await supabaseClient.rpc("update_my_avatar", {
    p_avatar_url: publicUrl,
  });
  if (rpcError) throw rpcError;

  invalidateUserRoleCache(session.user.id);
  return publicUrl;
}

async function removeUserAvatar(session) {
  if (!session?.user?.email) throw new Error("Not signed in");

  const folder = avatarStorageFolder(session.user.email);
  await supabaseClient.storage.from(AVATAR_BUCKET).remove([
    `${folder}/avatar.jpg`,
    `${folder}/avatar.png`,
    `${folder}/avatar.webp`,
  ]);

  const { error: rpcError } = await supabaseClient.rpc("update_my_avatar", {
    p_avatar_url: null,
  });
  if (rpcError) throw rpcError;
  clearSignedAvatarCache();

  invalidateUserRoleCache(session.user.id);
}
