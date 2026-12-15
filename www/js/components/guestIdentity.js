/**
 * js/components/guestIdentity.js
 * ─────────────────────────────────────────────────────
 * Shared guest-identity form fields (phone + ID/passport) used by every
 * place a guest is checked in: CheckInModal.js (walk-ins) and the
 * Reservations tab's "Assign room" picker (website bookings).
 *
 * Phone is always required. The guest must give EITHER a national ID or
 * a passport number — never neither. The ID number itself is sensitive:
 * after save, only the owner can read it back (see IdentityReveal.js).
 *
 * Pure DOM-string helpers — no state, no API. Same ignorant-of-state
 * pattern as payments.js.
 */

export const ID_TYPES = [
  { value: "national_id", label: "National ID" },
  { value: "passport", label: "Passport" }
];

const INPUT_CLS =
  "w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2.5 text-sm text-white " +
  "placeholder-gray-600 focus:outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 transition-colors";

function _esc(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}

/**
 * @param {string} prefix - DOM id prefix, e.g. "ci" → #ci-guest-phone, #ci-id-type, #ci-id-number
 * @param {{ phone?: string, idType?: string, idNumber?: string }} [initial]
 */
export function buildGuestIdentityFields(prefix, initial = {}) {
  const idType = initial.idType ?? "national_id";
  return `
    <div class="space-y-3">
      <div>
        <label class="block text-xs font-semibold text-gray-400 mb-1.5" for="${prefix}-guest-phone">Phone number</label>
        <input id="${prefix}-guest-phone" type="tel" inputmode="tel" autocomplete="off"
          value="${_esc(initial.phone ?? "")}" placeholder="e.g. 0712 345 678"
          class="${INPUT_CLS}" />
      </div>
      <div class="grid grid-cols-1 min-[400px]:grid-cols-5 gap-2">
        <div class="min-[400px]:col-span-2">
          <label class="block text-xs font-semibold text-gray-400 mb-1.5" for="${prefix}-id-type">ID type</label>
          <select id="${prefix}-id-type" class="${INPUT_CLS}">
            ${ID_TYPES.map((t) => `<option value="${t.value}" ${t.value === idType ? "selected" : ""}>${t.label}</option>`).join("")}
          </select>
        </div>
        <div class="min-[400px]:col-span-3">
          <label class="block text-xs font-semibold text-gray-400 mb-1.5" for="${prefix}-id-number">
            <span id="${prefix}-id-number-label">${idType === "passport" ? "Passport no." : "ID no."}</span>
          </label>
          <input id="${prefix}-id-number" type="text" autocomplete="off" autocapitalize="characters"
            value="${_esc(initial.idNumber ?? "")}" placeholder="${idType === "passport" ? "e.g. A1234567" : "e.g. 12345678"}"
            class="${INPUT_CLS}" />
        </div>
      </div>
    </div>
  `;
}

/**
 * Keeps the ID-number label/placeholder in step with the type dropdown,
 * and calls `onChange` on any edit so the host can re-validate.
 * Safe to call once per render of the fields.
 */
export function wireGuestIdentityFields(prefix, onChange) {
  const typeEl = document.getElementById(`${prefix}-id-type`);
  const numEl = document.getElementById(`${prefix}-id-number`);
  const labelEl = document.getElementById(`${prefix}-id-number-label`);
  const phoneEl = document.getElementById(`${prefix}-guest-phone`);

  typeEl?.addEventListener("change", () => {
    const isPassport = typeEl.value === "passport";
    if (labelEl) labelEl.textContent = isPassport ? "Passport no." : "ID no.";
    if (numEl) numEl.placeholder = isPassport ? "e.g. A1234567" : "e.g. 12345678";
    onChange?.();
  });
  numEl?.addEventListener("input", () => onChange?.());
  phoneEl?.addEventListener("input", () => onChange?.());
}

/** Reads the three fields back out of the DOM. */
export function readGuestIdentity(prefix) {
  return {
    guest_phone: document.getElementById(`${prefix}-guest-phone`)?.value.trim() ?? "",
    guest_id_type: document.getElementById(`${prefix}-id-type`)?.value ?? "national_id",
    guest_id_number: (document.getElementById(`${prefix}-id-number`)?.value ?? "").trim().toUpperCase()
  };
}

/**
 * Mirrors the gateway's validateGuestIdentity() so the form can block
 * Save early with a readable message (the gateway re-checks regardless).
 * @returns {{ valid: boolean, message: string }}
 */
export function validateGuestIdentity({ guest_phone, guest_id_type, guest_id_number }) {
  const digits = String(guest_phone ?? "").replace(/\D/g, "");
  if (digits.length < 9 || digits.length > 15) {
    return { valid: false, message: "Enter the guest's phone number." };
  }
  const label = guest_id_type === "passport" ? "passport" : "ID";
  const id = String(guest_id_number ?? "").trim();
  if (id.length < 5 || id.length > 20 || !/^[A-Za-z0-9\-/ ]+$/.test(id)) {
    return { valid: false, message: `Enter the guest's ${label} number.` };
  }
  return { valid: true, message: "" };
}
