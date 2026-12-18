import axios from "axios";

/** Normalize base URL so callers can safely append `/api/...` without doubling. */
const normalizeApiBase = (url) => {
  if (!url) return "";
  return String(url).replace(/\/$/, "").replace(/\/api$/i, "");
};

export const getApiBaseUrl = () => {
  const envUrl = process.env.REACT_APP_BACKEND_URL;
  if (envUrl && envUrl !== "http://localhost:5000") {
    const normalized = normalizeApiBase(envUrl);
    // `/api` alone is not a host — treat as same-origin
    if (normalized) return normalized;
  }
  if (
    typeof window !== "undefined" &&
    window.location.hostname !== "localhost" &&
    window.location.hostname !== "127.0.0.1"
  ) {
    return window.location.origin;
  }
  return normalizeApiBase(envUrl) || "http://localhost:5000";
};

const client = axios.create({
  baseURL: getApiBaseUrl()
});

export default client;