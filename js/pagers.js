// @ts-check
/* global AppDialog, AppError, AppCache */

/**
 * "Load more" and windowed (Back / More) pagers for long lists.
 */

/**
 * Append a "Showing N of M" line and a Load more button. No-op when already mounted.
 * @returns {{ info: HTMLElement|null, button: HTMLButtonElement|null }}
 */
function mountLoadMorePager(container, { infoId, buttonId, onMore }) {
  if (!container) return { info: null, button: null };
  if (!container.querySelector(".pagination-controls")) {
    const wrap = document.createElement("div");
    wrap.className = "pagination-controls";
    wrap.innerHTML = `
      <div class="pagination-info">
        <span id="${infoId}" class="muted"></span>
      </div>
      <button type="button" id="${buttonId}" class="button-secondary hidden">Load more</button>
    `;
    container.appendChild(wrap);
    if (onMore) wrap.querySelector("button")?.addEventListener("click", onMore);
  }
  return {
    info: document.getElementById(infoId),
    button: /** @type {HTMLButtonElement | null} */ (document.getElementById(buttonId)),
  };
}

/**
 * @param {{ info?: HTMLElement|null, button?: HTMLButtonElement|null, extraInfo?: HTMLElement|null, shown: number, total: number, hasMore: boolean, noun?: string }} state
 */
function syncLoadMorePager({ info, button, extraInfo, shown, total, hasMore, noun = "entries" }) {
  const text = total > 0 ? `Showing ${Math.min(shown, total)} of ${total} ${noun}` : "";
  if (info) info.textContent = text;
  if (extraInfo) extraInfo.textContent = text;
  if (button) {
    button.disabled = false;
    button.textContent = "Load more";
    button.classList.toggle("hidden", !(hasMore && shown > 0));
  }
}

/**
 * Append Back and Load more for a windowed page (meter history).
 * @returns {{ info: HTMLElement|null, back: HTMLButtonElement|null, more: HTMLButtonElement|null }}
 */
function mountWindowPager(container, { infoId, backId, moreId, onBack, onMore }) {
  if (!container) return { info: null, back: null, more: null };
  if (!container.querySelector(".pagination-controls")) {
    const wrap = document.createElement("div");
    wrap.className = "pagination-controls";
    wrap.innerHTML = `
      <div class="pagination-info">
        <span id="${infoId}" class="muted"></span>
      </div>
      <div class="pagination-buttons">
        <button type="button" id="${backId}" class="button-secondary hidden">Back</button>
        <button type="button" id="${moreId}" class="button-secondary hidden">Load more</button>
      </div>
    `;
    container.appendChild(wrap);
    if (onBack) document.getElementById(backId)?.addEventListener("click", onBack);
    if (onMore) document.getElementById(moreId)?.addEventListener("click", onMore);
  }
  return {
    info: document.getElementById(infoId),
    back: /** @type {HTMLButtonElement | null} */ (document.getElementById(backId)),
    more: /** @type {HTMLButtonElement | null} */ (document.getElementById(moreId)),
  };
}

/**
 * @param {{ info?: HTMLElement|null, back?: HTMLButtonElement|null, more?: HTMLButtonElement|null, page: number, pageSize: number, total: number, singlePageText?: string, moreLabel?: string }} state
 */
function syncWindowPager({ info, back, more, page, pageSize, total, singlePageText, moreLabel }) {
  const totalPages = total > 0 ? Math.ceil(total / pageSize) : 0;
  if (info) {
    if (!total) info.textContent = "";
    else if (totalPages <= 1 && singlePageText) info.textContent = singlePageText;
    else {
      const from = page * pageSize + 1;
      const to = Math.min((page + 1) * pageSize, total);
      info.textContent = `Showing ${from}–${to} of ${total}`;
    }
  }
  const multi = totalPages > 1;
  if (back) {
    back.disabled = page <= 0;
    back.classList.toggle("hidden", !multi);
  }
  if (more) {
    more.disabled = page >= totalPages - 1;
    if (moreLabel) more.textContent = moreLabel;
    more.classList.toggle("hidden", !multi);
  }
}
