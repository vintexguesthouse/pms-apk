/**
 * js/components/ReservationsTab.js
 * ─────────────────────────────────────────────────────
 * Renders the "Reservations" view — one card per reservation submitted
 * through the public website, each listing its reservation_line_items
 * (one row per room category requested).
 *
 * What the front desk can do here:
 *  - Search (name / phone / ref / room) and filter by status. Open
 *    reservations are ordered by who arrives soonest, with an "arrives
 *    today / tomorrow" chip so the day's arrivals stand out.
 *  - Assign a room to a pending/confirmed line item. The picker lists the
 *    requested category's free rooms first; "Show all rooms" reveals every
 *    other free room (no separate screens). Assigning is a REAL check-in,
 *    so the same panel captures the guest's phone (pre-filled from the
 *    website booking) and ID/passport number, plus a freely-typed rate.
 *  - Change room after a guest is already checked in (same picker).
 *  - Confirm / cancel / DELETE a reservation at any stage (two-tap
 *    in-place confirm — never window.confirm()).
 *
 * This component never imports state.js or api.js — same
 * ignorant-of-state pattern CheckInModal.js / CheckOutModal.js use. All
 * data and actions come in through `callbacks`.
 *
 * A finished reservation (cancelled, or checked in with the stay already
 * over) renders in a closed <details> (muted) instead of being removed, so
 * it can still be found. A reservation whose guest is still in the house
 * stays expanded, so "Change room" is right there after assigning.
 *
 * Exports:
 *  - renderReservationsTab(reservations, lineItems, callbacks)
 */

import {
  buildGuestIdentityFields,
  wireGuestIdentityFields,
  readGuestIdentity,
  validateGuestIdentity
} from "./guestIdentity.js";

// ─────────────────────────────────────────────────────
// Module-level state
// ─────────────────────────────────────────────────────
//
// Only one Reservations view is ever mounted at a time, so it's safe to
// keep view state here rather than threading it through every render.

let _lastArgs = null; // { reservations, lineItems, callbacks } from the last render
let _filter = "all"; // all | pending | confirmed | checked_in | cancelled
let _search = "";
const _pendingKeys = new Set(); // two-tap confirm keys: "li:<id>", "res:<id>", "del:<id>"
const _openDetails = new Set(); // reservation ids whose collapsed <details> the user opened

/**
 * The single open inline panel (assign-room or change-room), or null.
 * @type {null | {
 *   lineItemId: string, mode: "assign"|"switch", showAll: boolean,
 *   roomName: string|null, rate: string, rateTouched: boolean,
 *   identity: { phone?: string, idType?: string, idNumber?: string }|null,
 *   busy: boolean
 * }}
 */
let _panel = null;

function _armPending(key) {
  _pendingKeys.add(key);
  _renderList();
  setTimeout(() => {
    if (_pendingKeys.has(key)) {
      _pendingKeys.delete(key);
      _renderList();
    }
  }, 3000);
}

// ─────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────

function _esc(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}

function _fmtDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-KE", { day: "2-digit", month: "short", year: "numeric" });
}

function _ksh(n) {
  if (n == null || isNaN(n)) return "—";
  return `KSH ${Number(n).toLocaleString("en-KE")}`;
}

/** Local-midnight Date from an ISO-ish string ("YYYY-MM-DD" or full ISO). */
function _dayStart(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function _today() {
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  return t;
}

function _nights(reservation) {
  if (!reservation.check_in || !reservation.check_out) return null;
  const n = Math.round((_dayStart(reservation.check_out) - _dayStart(reservation.check_in)) / 86400000);
  return n > 0 ? n : null;
}

function _statusBadge(status) {
  const map = {
    pending: { label: "Pending", cls: "bg-amber-900/50 text-amber-300 border-amber-700/40" },
    confirmed: { label: "Confirmed", cls: "bg-blue-900/50 text-blue-300 border-blue-700/40" },
    checked_in: { label: "Checked In", cls: "bg-emerald-900/50 text-emerald-300 border-emerald-700/40" },
    cancelled: { label: "Cancelled", cls: "bg-gray-800 text-gray-500 border-gray-700" }
  };
  const entry = map[status] ?? { label: status ?? "—", cls: "bg-gray-800 text-gray-400 border-gray-700" };
  return `<span class="inline-block text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full border ${entry.cls}">${_esc(entry.label)}</span>`;
}

/** "Arrives today" / "Tomorrow" / "In 3 days" / "2 days late" — for still-open reservations only. */
function _arrivalInfo(reservation) {
  if (!reservation.check_in) return { days: null, html: "" };
  const days = Math.round((_dayStart(reservation.check_in) - _today()) / 86400000);

  let label;
  let cls;
  if (days === 0) {
    label = "Arrives today";
    cls = "bg-amber-500/15 text-amber-300 border-amber-600/40";
  } else if (days === 1) {
    label = "Tomorrow";
    cls = "bg-sky-500/10 text-sky-300 border-sky-700/40";
  } else if (days > 1) {
    label = `In ${days} days`;
    cls = "bg-gray-800 text-gray-400 border-gray-700";
  } else {
    label = `${Math.abs(days)} day${days === -1 ? "" : "s"} late`;
    cls = "bg-red-500/10 text-red-300 border-red-800/50";
  }
  return { days, html: `<span class="inline-block text-[10px] font-semibold px-2 py-0.5 rounded-full border ${cls}">${label}</span>` };
}

/** Line items belonging to one reservation. */
function _lineItemsFor(reservation, lineItems) {
  return lineItems.filter((li) => {
    const ref = li.reservation_id;
    return Array.isArray(ref) ? ref.includes(reservation.airtable_id) : ref === reservation.airtable_id;
  });
}

/** True once every room request is either checked in or cancelled (and there is at least one). */
function _isAllDone(items) {
  return items.length > 0 && items.every((li) => li.status === "checked_in" || li.status === "cancelled");
}

/** Which filter bucket a reservation falls into. */
function _bucket(reservation, items) {
  if (reservation.status === "cancelled") return "cancelled";
  if (_isAllDone(items)) return items.some((li) => li.status === "checked_in") ? "checked_in" : "cancelled";
  return reservation.status === "confirmed" ? "confirmed" : "pending";
}

function _matchesSearch(reservation, items, query) {
  if (!query) return true;
  const hay = [
    reservation.guest_name,
    reservation.guest_phone,
    reservation.guest_email,
    reservation.airtable_id,
    ...items.map((li) => li.assigned_room_name)
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return hay.includes(query);
}

// ─────────────────────────────────────────────────────
// Inline panel (assign room / change room)
// ─────────────────────────────────────────────────────

/** Free rooms for this line item: { sameCategory, other } (other = every remaining free room). */
function _candidateRooms(lineItem, callbacks) {
  const sameCategory = callbacks.getAvailableRoomsForCategory?.(lineItem.category_id, []) ?? [];
  const sameNames = new Set(sameCategory.map((r) => r.room_name));
  const everything = callbacks.getAllAvailableRooms?.([]) ?? sameCategory;
  const other = everything.filter((r) => !sameNames.has(r.room_name));
  return { sameCategory, other };
}

/** Rate to pre-fill: keep a negotiated rate when moving to a same-priced room, else the new room's base rate. */
function _defaultRate(room, lineItem, callbacks) {
  if (!room) return "";
  if (_panel?.mode === "switch") {
    const current = callbacks.getAssignedBooking?.(lineItem);
    if (current && Number(current.base_rate) === Number(room.base_rate) && Number(current.charged_rate) > 0) {
      return String(current.charged_rate);
    }
  }
  return String(room.base_rate ?? "");
}

function _roomOption(room, selected) {
  return `<option value="${_esc(room.room_name)}" ${selected ? "selected" : ""}>${_esc(room.room_name)} — ${_ksh(room.base_rate)}</option>`;
}

function _buildRoomSelectHtml(lineItem, callbacks) {
  const { sameCategory, other } = _candidateRooms(lineItem, callbacks);
  const visible = _panel.showAll ? [...sameCategory, ...other] : sameCategory;

  if (visible.length === 0) {
    return `<p class="text-xs text-gray-500 italic">No free ${_esc(lineItem.category_name ?? "matching")} rooms right now.</p>`;
  }

  const chosen = visible.some((r) => r.room_name === _panel.roomName) ? _panel.roomName : visible[0].room_name;
  _panel.roomName = chosen;

  const groups = [];
  if (sameCategory.length) {
    groups.push(
      `<optgroup label="${_esc(lineItem.category_name ?? "Requested category")}">${sameCategory
        .map((r) => _roomOption(r, r.room_name === chosen))
        .join("")}</optgroup>`
    );
  }
  if (_panel.showAll && other.length) {
    groups.push(`<optgroup label="Other rooms">${other.map((r) => _roomOption(r, r.room_name === chosen)).join("")}</optgroup>`);
  }

  return `
    <select id="rv-room"
      class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2.5 text-sm text-white
             focus:outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 transition-colors">
      ${groups.join("")}
    </select>
  `;
}

function _buildPanel(reservation, lineItem, callbacks) {
  const { sameCategory, other } = _candidateRooms(lineItem, callbacks);
  const isSwitch = _panel.mode === "switch";
  const selectHtml = _buildRoomSelectHtml(lineItem, callbacks);
  const hasSelect = selectHtml.includes('id="rv-room"');

  const all = [...sameCategory, ...other];
  const selectedRoom = all.find((r) => r.room_name === _panel.roomName) ?? null;
  const rateValue = _panel.rateTouched ? _panel.rate : _defaultRate(selectedRoom, lineItem, callbacks);
  _panel.rate = rateValue;

  const current = isSwitch ? callbacks.getAssignedBooking?.(lineItem) : null;
  const showAllBtn =
    !_panel.showAll && other.length > 0
      ? `<button type="button" data-action="show-all-rooms"
           class="text-xs font-semibold text-brand-400 hover:text-brand-300 transition-colors">
           Show all rooms (${other.length} more)
         </button>`
      : "";

  const identityHtml = isSwitch
    ? ""
    : `
      <div class="pt-1">
        <p class="text-[11px] font-semibold text-gray-500 uppercase tracking-widest mb-2">Guest contact &amp; ID</p>
        ${buildGuestIdentityFields("rv", {
          phone: _panel.identity?.phone ?? reservation.guest_phone ?? "",
          idType: _panel.identity?.idType ?? "national_id",
          idNumber: _panel.identity?.idNumber ?? ""
        })}
      </div>`;

  return `
    <div class="mt-3 rounded-xl border border-brand-700/40 bg-gray-900 px-3 py-3 sm:px-4 sm:py-4 space-y-3" data-panel-for="${_esc(lineItem.line_item_id)}">
      <div class="flex items-center justify-between">
        <p class="text-sm font-semibold text-white">${isSwitch ? "Change room" : "Assign a room &amp; check in"}</p>
        <button type="button" data-action="panel-cancel" title="Close"
          class="w-7 h-7 flex items-center justify-center rounded-lg bg-gray-800 hover:bg-gray-700 text-gray-500 hover:text-white transition-colors">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/>
          </svg>
        </button>
      </div>

      ${isSwitch && current ? `<p class="text-xs text-gray-500">Now in <span class="font-mono text-gray-300">${_esc(current.room_name)}</span> at ${_ksh(current.charged_rate)} / night.</p>` : ""}

      <div id="rv-room-wrap" class="space-y-2">
        <label class="block text-xs font-semibold text-gray-400" for="rv-room">${isSwitch ? "Move to" : "Room"}</label>
        ${selectHtml}
        ${showAllBtn}
      </div>

      ${
        hasSelect
          ? `
      <div>
        <label class="block text-xs font-semibold text-gray-400 mb-1.5" for="rv-rate">
          Rate per night <span class="text-gray-600 font-normal ml-1">(type any amount)</span>
        </label>
        <input id="rv-rate" type="number" inputmode="numeric" min="1" step="1" value="${_esc(rateValue)}"
          class="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2.5 text-sm text-white font-mono
                 focus:outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 transition-colors" />
      </div>`
          : ""
      }

      ${hasSelect ? identityHtml : ""}

      <p id="rv-panel-msg" class="text-xs text-red-400 hidden"></p>

      <button type="button" id="rv-confirm" data-action="panel-confirm" disabled
        class="w-full py-2.5 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-brand-700 to-brand-600
               hover:from-brand-600 hover:to-brand-500 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
        ${_panel.busy ? "Working…" : isSwitch ? "Move guest" : "Check in &amp; assign"}
      </button>
    </div>
  `;
}

/** Reads the panel's live inputs into _panel so a re-render doesn't lose what was typed. */
function _snapshotPanel() {
  if (!_panel) return;
  const room = document.getElementById("rv-room");
  const rate = document.getElementById("rv-rate");
  if (room) _panel.roomName = room.value;
  if (rate) _panel.rate = rate.value;
  if (_panel.mode === "assign" && document.getElementById("rv-guest-phone")) {
    const id = readGuestIdentity("rv");
    _panel.identity = { phone: id.guest_phone, idType: id.guest_id_type, idNumber: id.guest_id_number };
  }
}

/** Enables/disables the panel's confirm button from the current field values. Returns the validity message ("" = ok). */
function _refreshPanelButton() {
  if (!_panel) return "";
  const btn = document.getElementById("rv-confirm");
  const msg = document.getElementById("rv-panel-msg");
  if (!btn) return "";

  let message = "";
  const room = document.getElementById("rv-room")?.value;
  const rate = Number(document.getElementById("rv-rate")?.value);

  if (!room) message = "Pick a room.";
  else if (!(rate > 0)) message = "Enter a rate.";
  else if (_panel.mode === "assign") {
    const check = validateGuestIdentity(readGuestIdentity("rv"));
    if (!check.valid) message = check.message;
  }

  btn.disabled = Boolean(message) || _panel.busy;
  if (msg) {
    // Only nag once the attendant has started typing — a fresh panel shouldn't open in red.
    const touched = _panel.rateTouched || Boolean(document.getElementById("rv-id-number")?.value);
    msg.textContent = message;
    msg.classList.toggle("hidden", !message || !touched);
  }
  return message;
}

// ─────────────────────────────────────────────────────
// HTML builders
// ─────────────────────────────────────────────────────

function _buildLineItemRow(reservation, lineItem, callbacks) {
  const isPending = lineItem.status === "pending";
  const isConfirmedLi = lineItem.status === "confirmed";
  const isCheckedIn = lineItem.status === "checked_in";
  const isCancelled = lineItem.status === "cancelled";
  const canAssign = isPending || isConfirmedLi; // a confirmed request still needs a physical room
  const canSwitch = isCheckedIn && Boolean(lineItem.assigned_booking_id);
  const panelOpen = _panel?.lineItemId === lineItem.line_item_id;
  const cancelKey = `li:${lineItem.line_item_id}`;
  const cancelArmed = _pendingKeys.has(cancelKey);

  const btnBase = "flex-1 sm:flex-none text-center text-xs font-semibold px-3 py-2.5 sm:py-2 rounded-lg border transition-colors";
  const quietBtn = "bg-gray-800 hover:bg-brand-700 border-gray-700 hover:border-brand-500 text-gray-300 hover:text-white";

  let rightHtml;
  if (isCheckedIn) {
    rightHtml = `
      <div class="flex items-center justify-between sm:justify-start gap-2">
        <span class="text-xs font-mono text-emerald-400">${_esc(lineItem.assigned_room_name ?? "—")}</span>
        ${
          canSwitch
            ? `<button type="button" data-action="open-panel" data-mode="switch" data-line-item-id="${_esc(lineItem.line_item_id)}"
                 class="${btnBase} ${quietBtn}">${panelOpen ? "Close" : "Change room"}</button>`
            : ""
        }
      </div>`;
  } else if (isCancelled) {
    rightHtml = `<span class="text-xs text-gray-600 italic">Cancelled</span>`;
  } else {
    rightHtml = `
      <div class="flex items-center gap-2 w-full sm:w-auto">
        <button type="button" data-action="open-panel" data-mode="assign" data-line-item-id="${_esc(lineItem.line_item_id)}"
          class="${btnBase} ${quietBtn}">${panelOpen ? "Close" : "Assign room"}</button>
        <button type="button" data-action="cancel-line-item" data-line-item-id="${_esc(lineItem.line_item_id)}"
          class="${btnBase} ${
            cancelArmed
              ? "bg-red-700 border-red-500 text-white"
              : "bg-gray-800 hover:bg-red-900/40 border-gray-700 hover:border-red-700 text-gray-500 hover:text-red-400"
          }">${cancelArmed ? "Confirm?" : "Cancel"}</button>
      </div>`;
  }

  const qty = Number(lineItem.quantity ?? 1);
  return `
    <div class="py-3 border-t border-gray-800/70 first:border-t-0">
      <div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <div class="min-w-0">
          <p class="text-sm text-white truncate">
            ${_esc(lineItem.category_name ?? lineItem.category_id ?? "Room")}
            ${qty > 1 ? `<span class="text-gray-500 font-mono text-xs">× ${qty}</span>` : ""}
          </p>
          <p class="text-xs text-gray-600 font-mono">${_ksh(lineItem.price_per_night_at_booking)} / night at booking</p>
        </div>
        <div class="sm:shrink-0">${rightHtml}</div>
      </div>
      ${panelOpen && (canAssign || canSwitch) ? _buildPanel(reservation, lineItem, callbacks) : ""}
    </div>
  `;
}

function _actionBtn(action, resId, label, armedLabel, armed, tone) {
  const tones = {
    blue: "bg-blue-900/40 hover:bg-blue-800/60 border-blue-700/40 text-blue-300 hover:text-white",
    quiet: "bg-gray-800 hover:bg-red-900/40 border-gray-700 hover:border-red-700 text-gray-500 hover:text-red-400"
  };
  return `<button type="button" data-action="${action}" data-reservation-id="${_esc(resId)}"
    class="text-[11px] font-semibold px-3 py-2.5 sm:py-1.5 rounded-lg border transition-colors ${
      armed ? "bg-red-700 border-red-500 text-white" : tones[tone]
    }">${armed ? armedLabel : label}</button>`;
}

function _buildReservationCard(reservation, items, callbacks) {
  const done = _isAllDone(items);
  const bucket = _bucket(reservation, items);
  const open = bucket === "pending" || bucket === "confirmed";
  const nights = _nights(reservation);
  const resId = reservation.airtable_id;
  const arrival = open ? _arrivalInfo(reservation) : { days: null, html: "" };

  const phone = reservation.guest_phone
    ? `<a href="tel:${_esc(String(reservation.guest_phone).replace(/[^\d+]/g, ""))}"
         class="text-xs text-brand-400 hover:text-brand-300 font-mono">${_esc(reservation.guest_phone)}</a>`
    : `<span class="text-xs text-gray-600">No phone on file</span>`;

  const actions = [
    reservation.status === "pending" && open ? _actionBtn("confirm-reservation", resId, "Confirm", "Confirm", false, "blue") : "",
    open ? _actionBtn("cancel-reservation", resId, "Cancel", "Confirm cancel?", _pendingKeys.has(`res:${resId}`), "quiet") : "",
    // Delete is available at every stage — any booking already created
    // from this reservation is a separate record and stays put.
    _actionBtn("delete-reservation", resId, "Delete", "Confirm delete?", _pendingKeys.has(`del:${resId}`), "quiet")
  ]
    .filter(Boolean)
    .join("");

  const bodyHtml = `
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <p class="text-base font-semibold text-white truncate">${_esc(reservation.guest_name ?? "—")}</p>
        <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
          ${phone}
          ${reservation.guest_email ? `<span class="text-gray-700">·</span><span class="text-xs text-gray-500 truncate">${_esc(reservation.guest_email)}</span>` : ""}
        </div>
      </div>
      <div class="flex flex-col items-end gap-1.5 shrink-0">
        ${_statusBadge(bucket)}
        ${arrival.html}
      </div>
    </div>

    <div class="grid grid-cols-2 sm:grid-cols-3 gap-px rounded-lg overflow-hidden bg-gray-800 mt-3">
      <div class="bg-gray-950/70 px-3 py-2">
        <p class="text-[10px] uppercase tracking-wider text-gray-600 font-semibold">Check-in</p>
        <p class="text-xs text-gray-200 mt-0.5">${_fmtDate(reservation.check_in)}</p>
      </div>
      <div class="bg-gray-950/70 px-3 py-2">
        <p class="text-[10px] uppercase tracking-wider text-gray-600 font-semibold">Check-out</p>
        <p class="text-xs text-gray-200 mt-0.5">${_fmtDate(reservation.check_out)}</p>
      </div>
      <div class="bg-gray-950/70 px-3 py-2 col-span-2 sm:col-span-1">
        <p class="text-[10px] uppercase tracking-wider text-gray-600 font-semibold">Stay</p>
        <p class="text-xs text-gray-200 mt-0.5">${nights ? `${nights} night${nights === 1 ? "" : "s"}` : "—"} · ${reservation.num_guests ?? "—"} guest${Number(reservation.num_guests) === 1 ? "" : "s"}</p>
      </div>
    </div>

    ${reservation.notes ? `<p class="text-xs text-gray-500 italic mt-3">“${_esc(reservation.notes)}”</p>` : ""}

    <div class="bg-gray-950/50 border border-gray-800 rounded-lg px-3 sm:px-4 mt-3">
      ${
        items.length === 0
          ? `<p class="text-xs text-gray-600 italic py-3">No rooms requested.</p>`
          : items.map((li) => _buildLineItemRow(reservation, li, callbacks)).join("")
      }
    </div>

    <div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between mt-3">
      <span class="text-[10px] font-mono text-gray-700 truncate">${_esc(resId)}${reservation.source ? ` · ${_esc(reservation.source)}` : ""}</span>
      <div class="grid grid-flow-col auto-cols-fr gap-1.5 sm:flex sm:items-center">${actions}</div>
    </div>
  `;

  // Collapse only what's truly finished: cancelled, or checked in with the stay already over.
  // A guest still in the house stays expanded so "Change room" is right there.
  const stayOver = reservation.check_out ? _dayStart(reservation.check_out) < _today() : true;
  const collapse = bucket === "cancelled" || (done && bucket === "checked_in" && stayOver);

  if (collapse) {
    const panelInside = _panel != null && items.some((li) => li.line_item_id === _panel.lineItemId);
    const isOpen = _openDetails.has(resId) || panelInside;
    return `
      <details class="reservation-card bg-gray-900/60 border border-gray-800 rounded-xl px-3 py-3 sm:px-5 sm:py-4 opacity-70 hover:opacity-100 transition-opacity"
        data-reservation-id="${_esc(resId)}" ${isOpen ? "open" : ""}>
        <summary class="cursor-pointer flex items-center justify-between gap-3 list-none">
          <div class="min-w-0">
            <span class="text-sm font-semibold text-gray-300">${_esc(reservation.guest_name ?? "—")}</span>
            <span class="block sm:inline text-xs text-gray-600 sm:ml-2">${_fmtDate(reservation.check_in)} → ${_fmtDate(reservation.check_out)}</span>
          </div>
          ${_statusBadge(bucket)}
        </summary>
        <div class="mt-4">${bodyHtml}</div>
      </details>
    `;
  }

  return `
    <div class="reservation-card bg-gray-900/60 border ${
      arrival.days === 0 ? "border-amber-700/50" : "border-gray-800"
    } rounded-xl px-3 py-3 sm:px-5 sm:py-4 ${done ? "opacity-90" : ""}" data-reservation-id="${_esc(resId)}">
      ${bodyHtml}
    </div>
  `;
}

const _FILTERS = [
  ["all", "All"],
  ["pending", "Pending"],
  ["confirmed", "Confirmed"],
  ["checked_in", "Checked in"],
  ["cancelled", "Cancelled"]
];

function _buildShell() {
  return `
    <div class="mb-4 space-y-3">
      <div class="relative">
        <svg class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-600 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-4.35-4.35M17 10a7 7 0 11-14 0 7 7 0 0114 0z"/>
        </svg>
        <input id="reservations-search" type="text" placeholder="Search guest, phone, ref or room…" autocomplete="off"
          class="w-full bg-gray-900 border border-gray-800 rounded-lg pl-9 pr-3 py-2.5 text-sm text-white
                 placeholder-gray-600 focus:outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 transition-colors" />
      </div>
      <div id="reservations-filters" class="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1"></div>
    </div>
    <div id="reservations-list-root"></div>
  `;
}

function _renderFilters(counts) {
  const el = document.getElementById("reservations-filters");
  if (!el) return;
  el.innerHTML = _FILTERS.map(([key, label]) => {
    const active = _filter === key;
    return `<button type="button" data-action="set-filter" data-filter="${key}"
      class="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold transition-colors ${
        active
          ? "bg-brand-700 border-brand-500 text-white"
          : "bg-gray-900 border-gray-800 text-gray-400 hover:border-gray-600 hover:text-gray-200"
      }">${label}<span class="font-mono ${active ? "text-white/80" : "text-gray-600"}">${counts[key] ?? 0}</span></button>`;
  }).join("");
}

// ─────────────────────────────────────────────────────
// Render
// ─────────────────────────────────────────────────────

function _renderList() {
  if (!_lastArgs) return;
  _snapshotPanel();

  const { reservations, lineItems, callbacks } = _lastArgs;
  const container = document.getElementById("reservations-container");
  const emptyState = document.getElementById("reservations-empty-state");
  const listRoot = document.getElementById("reservations-list-root");
  if (!container || !listRoot) return;

  if (!reservations || reservations.length === 0) {
    container.classList.add("hidden");
    emptyState?.classList.remove("hidden");
    return;
  }
  container.classList.remove("hidden");
  emptyState?.classList.add("hidden");

  // Pair each reservation with its items once; bucket + count for the filter chips.
  const rows = reservations.map((r) => {
    const items = _lineItemsFor(r, lineItems);
    return { reservation: r, items, bucket: _bucket(r, items) };
  });

  const counts = { all: rows.length, pending: 0, confirmed: 0, checked_in: 0, cancelled: 0 };
  rows.forEach((row) => (counts[row.bucket] += 1));
  _renderFilters(counts);

  const query = _search.trim().toLowerCase();
  const visible = rows.filter(
    (row) => (_filter === "all" || row.bucket === _filter) && _matchesSearch(row.reservation, row.items, query)
  );

  // Open reservations first, soonest arrival at the top; finished ones after, newest first.
  const isOpenRow = (row) => row.bucket === "pending" || row.bucket === "confirmed";
  visible.sort((a, b) => {
    const ao = isOpenRow(a);
    const bo = isOpenRow(b);
    if (ao !== bo) return ao ? -1 : 1;
    if (ao) return _dayStart(a.reservation.check_in ?? 0) - _dayStart(b.reservation.check_in ?? 0);
    return new Date(b.reservation.created_at ?? 0) - new Date(a.reservation.created_at ?? 0);
  });

  if (visible.length === 0) {
    listRoot.innerHTML = `<p class="text-sm text-gray-600 italic text-center py-10">${
      query ? `No reservations match “${_esc(_search)}”.` : "Nothing in this filter."
    }</p>`;
    return;
  }

  listRoot.innerHTML = `<div class="space-y-3">${visible
    .map((row) => _buildReservationCard(row.reservation, row.items, callbacks))
    .join("")}</div>`;

  if (_panel) {
    wireGuestIdentityFields("rv", _refreshPanelButton);
    _refreshPanelButton();
  }
}

function _renderShellOnce() {
  const container = document.getElementById("reservations-container");
  if (!container || container.dataset.shellBuilt) return;
  container.dataset.shellBuilt = "true";
  container.innerHTML = _buildShell();

  container.querySelector("#reservations-search").addEventListener("input", (e) => {
    _search = e.target.value;
    _renderList();
  });
}

// ─────────────────────────────────────────────────────
// Event delegation (wired once)
// ─────────────────────────────────────────────────────

let _delegationWired = false;

function _wireDelegation() {
  if (_delegationWired) return;
  const container = document.getElementById("reservations-container");
  if (!container) return;
  _delegationWired = true;

  // Remember which collapsed cards the user opened, so a re-render doesn't snap them shut.
  container.addEventListener(
    "toggle",
    (e) => {
      const id = e.target?.dataset?.reservationId;
      if (!id || e.target.tagName !== "DETAILS") return;
      if (e.target.open) _openDetails.add(id);
      else _openDetails.delete(id);
    },
    true
  );

  // Room select → refresh the default rate (unless the attendant already typed one) + button state.
  container.addEventListener("change", (e) => {
    if (!_panel || e.target.id !== "rv-room" || !_lastArgs) return;
    _panel.roomName = e.target.value;
    if (!_panel.rateTouched) {
      const { lineItems, callbacks } = _lastArgs;
      const lineItem = lineItems.find((li) => li.line_item_id === _panel.lineItemId);
      if (lineItem) {
        const { sameCategory, other } = _candidateRooms(lineItem, callbacks);
        const room = [...sameCategory, ...other].find((r) => r.room_name === _panel.roomName);
        const rateEl = document.getElementById("rv-rate");
        if (rateEl) rateEl.value = _defaultRate(room, lineItem, callbacks);
      }
    }
    _refreshPanelButton();
  });

  container.addEventListener("input", (e) => {
    if (_panel && e.target.id === "rv-rate") {
      _panel.rateTouched = true;
      _refreshPanelButton();
    }
  });

  container.addEventListener("click", async (e) => {
    const target = (action) => e.target.closest(`[data-action="${action}"]`);

    // ── Filters ──
    const filterBtn = target("set-filter");
    if (filterBtn) {
      _filter = filterBtn.dataset.filter;
      _renderList();
      return;
    }

    // ── Inline panel ──
    const openBtn = target("open-panel");
    if (openBtn) {
      const id = openBtn.dataset.lineItemId;
      if (_panel?.lineItemId === id) {
        _panel = null;
      } else {
        _panel = {
          lineItemId: id,
          mode: openBtn.dataset.mode === "switch" ? "switch" : "assign",
          showAll: false,
          roomName: null,
          rate: "",
          rateTouched: false,
          identity: null,
          busy: false
        };
      }
      _renderList();
      return;
    }

    if (target("panel-cancel")) {
      _panel = null;
      _renderList();
      return;
    }

    if (target("show-all-rooms") && _panel) {
      // Re-render the picker in place — _snapshotPanel() keeps whatever's been typed.
      _panel.showAll = true;
      _renderList();
      return;
    }

    if (target("panel-confirm") && _panel && _lastArgs) {
      if (_panel.busy || _refreshPanelButton()) return;

      const { reservations, lineItems, callbacks } = _lastArgs;
      const lineItem = lineItems.find((li) => li.line_item_id === _panel.lineItemId);
      const reservation = lineItem ? reservations.find((r) => _lineItemsFor(r, lineItems).includes(lineItem)) : null;
      if (!lineItem || !reservation) return;

      const { sameCategory, other } = _candidateRooms(lineItem, callbacks);
      const roomName = document.getElementById("rv-room")?.value;
      const room = [...sameCategory, ...other].find((r) => r.room_name === roomName);
      if (!room) return;

      const chargedRate = Number(document.getElementById("rv-rate")?.value);
      const mode = _panel.mode;
      const identity = mode === "assign" ? readGuestIdentity("rv") : null;

      _snapshotPanel();
      _panel.busy = true;
      _renderList();

      let ok = false;
      try {
        ok =
          mode === "switch"
            ? await callbacks.onSwitchRoom?.(reservation, lineItem, room, { charged_rate: chargedRate })
            : await callbacks.onAssignRoom?.(reservation, lineItem, room, { charged_rate: chargedRate, identity });
      } finally {
        // Success closes the panel; failure keeps it open (with everything typed) so the attendant can retry.
        if (ok) _panel = null;
        else if (_panel) _panel.busy = false;
        _renderList();
      }
      return;
    }

    // ── Cancel a single room request ──
    const cancelLiBtn = target("cancel-line-item");
    if (cancelLiBtn) {
      const lineItemId = cancelLiBtn.dataset.lineItemId;
      const key = `li:${lineItemId}`;
      if (!_pendingKeys.has(key)) return _armPending(key);
      _pendingKeys.delete(key);
      const lineItem = _lastArgs?.lineItems.find((li) => li.line_item_id === lineItemId);
      if (lineItem) await _lastArgs.callbacks.onCancelLineItem?.(lineItem);
      return;
    }

    // ── Reservation-level actions ──
    const findReservation = (btn) => _lastArgs?.reservations.find((r) => r.airtable_id === btn.dataset.reservationId);

    const confirmBtn = target("confirm-reservation");
    if (confirmBtn) {
      const reservation = findReservation(confirmBtn);
      if (reservation) await _lastArgs.callbacks.onConfirmReservation?.(reservation);
      return;
    }

    const cancelResBtn = target("cancel-reservation");
    if (cancelResBtn) {
      const key = `res:${cancelResBtn.dataset.reservationId}`;
      if (!_pendingKeys.has(key)) return _armPending(key);
      _pendingKeys.delete(key);
      const reservation = findReservation(cancelResBtn);
      if (reservation) await _lastArgs.callbacks.onCancelReservation?.(reservation);
      return;
    }

    const deleteBtn = target("delete-reservation");
    if (deleteBtn) {
      const key = `del:${deleteBtn.dataset.reservationId}`;
      if (!_pendingKeys.has(key)) return _armPending(key);
      _pendingKeys.delete(key);
      const reservation = findReservation(deleteBtn);
      if (!reservation) return;
      _panel = null; // an open panel could belong to the reservation being removed
      await _lastArgs.callbacks.onDeleteReservation?.(reservation);
    }
  });
}

/**
 * Renders the Reservations view into #reservations-container.
 *
 * @param {Object[]} reservations
 * @param {Object[]} lineItems
 * @param {{
 *   getAvailableRoomsForCategory: (categoryId: string, excludeNames: string[]) => Object[],
 *   getAllAvailableRooms: (excludeNames: string[]) => Object[],
 *   getAssignedBooking: (lineItem: Object) => ({ room_name: string, base_rate: number, charged_rate: number }|null),
 *   onAssignRoom: (reservation, lineItem, room, opts: { charged_rate: number, identity: Object }) => Promise<boolean>,
 *   onSwitchRoom: (reservation, lineItem, room, opts: { charged_rate: number }) => Promise<boolean>,
 *   onCancelLineItem: (lineItem: Object) => Promise<void>,
 *   onConfirmReservation: (reservation: Object) => Promise<void>,
 *   onCancelReservation: (reservation: Object) => Promise<void>,
 *   onDeleteReservation: (reservation: Object) => Promise<void>
 * }} callbacks
 */
export function renderReservationsTab(reservations, lineItems, callbacks) {
  _lastArgs = { reservations: reservations ?? [], lineItems: lineItems ?? [], callbacks: callbacks ?? {} };
  _renderShellOnce();
  _wireDelegation();
  _renderList();
}
