/** Normalize stored appointment dates to YYYY-MM-DD without timezone shift. */
export const toDateOnlyString = (value) => {
  if (value == null || value === "") return "";

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    // Mongo date-only values are stored as UTC midnight — keep the UTC calendar day.
    return [
      value.getUTCFullYear(),
      String(value.getUTCMonth() + 1).padStart(2, "0"),
      String(value.getUTCDate()).padStart(2, "0"),
    ].join("-");
  }

  const raw = String(value).trim();
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return "";
  return [
    parsed.getUTCFullYear(),
    String(parsed.getUTCMonth() + 1).padStart(2, "0"),
    String(parsed.getUTCDate()).padStart(2, "0"),
  ].join("-");
};

/** Display date as MM/DD/YYYY from the stored calendar day (timezone-stable). */
export const formatAppointmentDate = (value) => {
  const iso = toDateOnlyString(value);
  if (!iso) return "";
  const [year, month, day] = iso.split("-");
  return `${month}/${day}/${year}`;
};

/** Display HH:mm wall-clock time as-is (no timezone conversion). */
export const formatAppointmentTime = (time) => {
  if (time == null || time === "") return "";
  const [hour, minute = "00"] = String(time).trim().split(":");
  if (hour === undefined || hour === "") return "";
  const hourNum = parseInt(hour, 10);
  if (Number.isNaN(hourNum)) return String(time);
  const isPM = hourNum >= 12;
  const formattedHour = hourNum % 12 || 12;
  return `${formattedHour}:${String(minute).padStart(2, "0")} ${isPM ? "PM" : "AM"}`;
};

/** Today's date in the viewer's local calendar as YYYY-MM-DD. */
export const localTodayString = () => {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
};

/**
 * Build a Date from the appointment's wall-clock date + time.
 * Uses the stored calendar day and HH:mm as entered (not UTC-shifted).
 */
export const parseAppointmentDateTime = (dateStr, timeStr) => {
  const cleanDate = toDateOnlyString(dateStr);
  if (!cleanDate) return null;

  const cleanTime = timeStr ? String(timeStr).trim().slice(0, 5) : "00:00";
  const [year, month, day] = cleanDate.split("-").map(Number);
  const [hours, minutes] = cleanTime.split(":").map((part) => parseInt(part, 10) || 0);
  const dt = new Date(year, month - 1, day, hours, minutes, 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt;
};

export const isAppointmentOverdue = (appointment, now = new Date()) => {
  if (!appointment || appointment.Checkup_Status === "Complete") return false;
  const dt = parseAppointmentDateTime(
    appointment.AppointmentDate,
    appointment.AppointmentTime
  );
  return Boolean(dt && dt < now);
};

export const getAppointmentStatusLabel = (appointment, now = new Date()) => {
  if (!appointment) return "Pending";
  if (appointment.Checkup_Status === "Complete") return "Complete";
  if (isAppointmentOverdue(appointment, now)) return "Overdue";
  return appointment.Checkup_Status || "Pending";
};

export const getAppointmentStatusBadgeClass = (appointment, now = new Date()) => {
  const status = getAppointmentStatusLabel(appointment, now);
  if (status === "Complete") return "ts-badge-ok";
  if (status === "Overdue") return "ts-badge-warn";
  return "ts-badge-accent";
};
