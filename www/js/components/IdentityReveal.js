/**
 * js/components/IdentityReveal.js
 * ─────────────────────────────────────────────────────
 * Owner-only "reveal guest ID" flow.
 *
 * Guest ID numbers are never part of the normal bookings payload — the
 * gateway strips them for every role. The owner taps "Reveal", a small
 * centered pop-up (NOT a full-page lock) asks for their login PIN, and
 * the gateway re-verifies that PIN before returning the number(s).
 *
 * Revealed numbers are kept in memory only (no localStorage, same rule
 * as the rest of the PMS) and forgotten after CACHE_MS, so the owner can
 * glance between a few cards without re-typing the PIN each time but an
 * unattended phone doesn't keep IDs on screen.
 *
 * Exports:
 *  - isOwnerView()                       → boolean
 *  - getRevealedIdentity(bookingId)      → { guest_phone, guest_id_type, guest_id_number } | null
 *  - revealGuestIds(bookingIds)          → Promise<Object|null>   (null = cancelled)
 *  - formatIdLabel(idType)               → "National ID" | "Passport"
 */

import { revealGuestIdentity } from "../services/api.js";
import { getActiveRole } from "../services/auth.js";

const CACHE_MS = 2 * 60 * 1000;
const _cache = new Map(); // bookingId -> { identity, expires }

export function isOwnerView() {
  return getActiveRole() === "owner";
}

export function formatIdLabel(idType) {
  return idType === "passport" ? "Passport" : "National ID";
}

export function getRevealedIdentity(bookingId) {
  const hit = _cache.get(String(bookingId));
  if (!hit) return null;
  if (Date.now() > hit.expires) {
    _cache.delete(String(bookingId));
    return null;
  }
  return hit.identity;
}

function _remember(identities) {
  const expires = Date.now() + CACHE_MS;
  Object.entries(identities ?? {}).forEach(([id, identity]) => _cache.set(String(id), { identity, expires }));
}

/**
 * Shows the PIN pop-up. Resolves with a { bookingId: identity } map once
 * the gateway accepts the PIN, or null if the owner cancels.
 * Wrong PINs stay in the pop-up with an inline error so they can retry.
 */
export function revealGuestIds(bookingIds) {
  const ids = (Array.isArray(bookingIds) ? bookingIds : [bookingIds]).filter(Boolean).map(String);
  if (ids.length === 0) return Promise.resolve(null);

  // Everything still fresh in memory — no need to ask again.
  const cached = {};
  ids.forEach((id) => {
    const hit = getRevealedIdentity(id);
    if (hit) cached[id] = hit;
  });
  if (Object.keys(cached).length === ids.length) return Promise.resolve(cached);

  return new Promise((resolve) => {
    const wrap = document.createElement("div");
    wrap.id = "identity-unlock-popup";
    wrap.className = "fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm";
    wrap.innerHTML = `
      <div class="w-full max-w-xs rounded-2xl bg-gray-900 border border-gray-700 shadow-2xl p-5">
        <p class="text-sm font-semibold text-white">Owner PIN required</p>
        <p class="text-xs text-gray-500 mt-1">Enter your login PIN to view the guest's ID.</p>
        <input id="identity-unlock-pin" type="password" autocomplete="off" autocapitalize="off"
          class="mt-4 w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2.5 text-sm text-white
                 focus:outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 transition-colors"
          placeholder="PIN" />
        <p id="identity-unlock-error" class="text-xs text-red-400 mt-2 hidden"></p>
        <div class="grid grid-cols-2 gap-2 mt-4">
          <button type="button" id="identity-unlock-cancel"
            class="py-2.5 rounded-xl text-sm font-medium bg-gray-800 hover:bg-gray-700 text-gray-300 transition-colors">Cancel</button>
          <button type="button" id="identity-unlock-submit"
            class="py-2.5 rounded-xl text-sm font-semibold text-white bg-brand-700 hover:bg-brand-600 transition-colors">Unlock</button>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);

    const pinEl = wrap.querySelector("#identity-unlock-pin");
    const errEl = wrap.querySelector("#identity-unlock-error");
    const submitBtn = wrap.querySelector("#identity-unlock-submit");
    pinEl.focus();

    const close = (value) => {
      wrap.remove();
      resolve(value);
    };

    const submit = async () => {
      const pin = pinEl.value.trim();
      if (!pin) return;
      submitBtn.disabled = true;
      submitBtn.textContent = "Checking…";
      errEl.classList.add("hidden");

      const result = await revealGuestIdentity(pin, ids);
      if (result.ok) {
        _remember(result.identities);
        close(result.identities);
        return;
      }
      errEl.textContent = result.error ?? "Could not unlock.";
      errEl.classList.remove("hidden");
      pinEl.value = "";
      pinEl.focus();
      submitBtn.disabled = false;
      submitBtn.textContent = "Unlock";
    };

    submitBtn.addEventListener("click", submit);
    pinEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submit();
      if (e.key === "Escape") close(null);
    });
    wrap.querySelector("#identity-unlock-cancel").addEventListener("click", () => close(null));
    wrap.addEventListener("click", (e) => {
      if (e.target === wrap) close(null);
    });
  });
}
