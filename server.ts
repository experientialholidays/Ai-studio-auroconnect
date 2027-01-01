import express from "express";
import path from "path";
import fs from "fs";
import http from "http";
import { createServer as createViteServer } from "vite";
import { WebSocketServer, WebSocket } from "ws";
import multer from "multer";
import { read, utils } from "xlsx";
import { db, adminDb, firebaseConfig, verifyAuthToken, isUserAdmin, isUserBlocked } from "./src/server/firebase-ai.js";
import { getBlockedUsers, blockUser, unblockUser } from "./src/server/blocked-users-store.js";
import { FieldValue } from "firebase-admin/firestore";
import { collection, doc, getDoc, getDocs, setDoc, addDoc, deleteDoc, updateDoc, query, orderBy, where, limit, startAfter } from "firebase/firestore";
import { GoogleGenAI } from "@google/genai";
import mammoth from "mammoth";
import * as cheerio from "cheerio";
import nodemailer from "nodemailer";

import knowledgeRouter from "./src/server/knowledge.js";
import scraperRouter from "./src/server/scraper.js";
import excelRouter from "./src/server/excel.js";
import { parseEventTimes } from "./src/server/dateTimeParser.js";

import dotenv from "dotenv";
dotenv.config();

// Admin verification utility
async function checkIfAdmin(token: string): Promise<boolean> {
    if (!token) return false;
    const verified = await verifyAuthToken(token);
    if (!verified || !verified.email) return false;
    return isUserAdmin(verified.email);
}
dotenv.config();

function cosineSimilarity(a: number[], b: number[]) {
    let dotProduct = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
        dotProduct += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }
    if (normA === 0 || normB === 0) return 0;
    return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

// AI setup
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { "User-Agent": "aistudio-build" } },
});
const MODEL = "gemini-3.5-flash-lite";






const app = express();
app.use(express.json());

const CANONICAL_ORIGIN = "https://auroconnect.info";
const DEFAULT_LOGO_URL = `${CANONICAL_ORIGIN}/logo-512.png`;
const DEFAULT_OG_IMAGE_URL = `${CANONICAL_ORIGIN}/og-square.jpg`;

// Security headers & preview host indexing guard
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  const effectiveHost = String(req.headers["x-forwarded-host"] || req.headers.host || "").toLowerCase();
  if (effectiveHost.includes("run.app") && !effectiveHost.includes("auroconnect.info")) {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
  }
  next();
});

const PDF_PROXY_MAX_BYTES = 25 * 1024 * 1024;
const PDF_PROXY_MAX_REDIRECTS = 3;
const PDF_PROXY_TIMEOUT_MS = 15000;

function isAllowedPdfProxyUrl(rawUrl: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const hostname = parsed.hostname.toLowerCase();
  const isAllowed =
    hostname === "firebasestorage.googleapis.com" ||
    hostname === "storage.googleapis.com" ||
    hostname === "firebasestorage.app" ||
    hostname.endsWith(".firebasestorage.app") ||
    hostname === "drive.google.com" ||
    hostname === "drive.usercontent.google.com" ||
    hostname === "docs.google.com" ||
    hostname.endsWith(".googleusercontent.com");
  return isAllowed ? parsed : null;
}

app.get("/api/pdf-proxy", async (req, res) => {
  try {
    const fileUrl = typeof req.query.url === "string" ? req.query.url.trim() : "";
    if (!fileUrl) {
      return res.status(400).send("Missing url parameter");
    }

    let currentUrl = isAllowedPdfProxyUrl(fileUrl);
    if (!currentUrl) {
      return res.status(403).send("Only HTTPS Firebase Storage and Google Drive PDF URLs are permitted");
    }

    let fetchRes: Response | null = null;
    for (let hops = 0; hops <= PDF_PROXY_MAX_REDIRECTS; hops++) {
      fetchRes = await fetch(currentUrl.toString(), {
        redirect: "manual",
        signal: AbortSignal.timeout(PDF_PROXY_TIMEOUT_MS)
      });

      if (fetchRes.status >= 300 && fetchRes.status < 400) {
        const location = fetchRes.headers.get("location");
        if (!location || hops === PDF_PROXY_MAX_REDIRECTS) {
          return res.status(502).send("Too many or invalid redirects");
        }
        let nextRawUrl: string;
        try {
          nextRawUrl = new URL(location, currentUrl).toString();
        } catch {
          return res.status(403).send("Invalid redirect target");
        }
        const allowedNext = isAllowedPdfProxyUrl(nextRawUrl);
        if (!allowedNext) {
          return res.status(403).send("Redirect target host is not permitted");
        }
        currentUrl = allowedNext;
        continue;
      }
      break;
    }

    if (!fetchRes || !fetchRes.ok) {
      return res.status(fetchRes ? fetchRes.status : 502).send("Failed to fetch PDF resource");
    }

    const rawContentType = (fetchRes.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (rawContentType && rawContentType !== "application/pdf" && rawContentType !== "application/octet-stream") {
      return res.status(415).send("Upstream resource is not a PDF");
    }

    const contentLengthHeader = fetchRes.headers.get("content-length");
    if (contentLengthHeader) {
      const declaredLength = parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declaredLength) && declaredLength > PDF_PROXY_MAX_BYTES) {
        return res.status(413).send("PDF exceeds 25 MB limit");
      }
    }

    // Stream with hard byte cap so oversized responses cannot exhaust memory
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    if (fetchRes.body) {
      const reader = fetchRes.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > PDF_PROXY_MAX_BYTES) {
            await reader.cancel().catch(() => {});
            return res.status(413).send("PDF exceeds 25 MB limit");
          }
          chunks.push(value);
        }
      }
    } else {
      const ab = await fetchRes.arrayBuffer();
      if (ab.byteLength > PDF_PROXY_MAX_BYTES) {
        return res.status(413).send("PDF exceeds 25 MB limit");
      }
      chunks.push(new Uint8Array(ab));
      totalBytes = ab.byteLength;
    }

    const buffer = Buffer.concat(chunks, totalBytes);
    // Reject disguised non-PDF files when upstream sent generic octet-stream
    if (rawContentType !== "application/pdf" && !buffer.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
      return res.status(415).send("Upstream resource is not a valid PDF");
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.send(buffer);
  } catch (err: any) {
    console.error("PDF proxy error:", err);
    res.status(502).send("Failed to proxy PDF resource");
  }
});






app.use(knowledgeRouter);
app.use(scraperRouter);
app.use(excelRouter);
function parseExcelDateToReadable(dateStr) {
  if (!dateStr) return "";
  const parts = dateStr.split("-");
  if (parts.length === 3) {
    const year = parseInt(parts[0], 10);
    const monthIndex = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    const d = new Date(year, monthIndex, day);
    if (!isNaN(d.getTime())) {
      const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      const monthStr = months[monthIndex] || "";
      const yearShort = String(year).slice(-2);
      return `${day} ${monthStr}'${yearShort}`;
    }
  }
  return dateStr;
}
function isValidTimeFormat(timeStr) {
  if (!timeStr) return false;
  const clean = timeStr.toLowerCase().trim();
  if (!/\d/.test(clean)) return false;
  const matchColon = clean.match(/(\d{1,2})[:.](\d{2})/);
  const matchAmPm = clean.match(/(\d{1,2})\s*(am|pm)/);
  const matchSimpleNum = clean.match(/^\s*\d{1,2}\s*$/);
  const matchRange = clean.match(/^\s*\d{1,2}\s*[-–—to]\s*\d{1,2}\s*$/i);
  return !!(matchColon || matchAmPm || matchSimpleNum || matchRange);
}
function calculateEndTimeIfMissing(startTime) {
  if (!startTime) return "";
  if (!isValidTimeFormat(startTime)) return startTime;
  const lower = startTime.toLowerCase().replace(/\s+/g, "");
  let isPm = lower.includes("pm");
  let isAm = lower.includes("am");
  let t = lower.replace("am", "").replace("pm", "");
  let parts = t.split(":");
  let hours = parseInt(parts[0], 10);
  let mins = parts.length > 1 ? parseInt(parts[1], 10) : 0;
  if (isNaN(hours)) return startTime;
  if (hours >= 12 && hours < 24 && !isAm && !isPm) {
    isPm = true;
    hours -= 12;
  }
  hours += 1;
  let ampm = isPm ? "pm" : "am";
  if (hours === 12 && !isPm) {
    ampm = "pm";
  } else if (hours === 12 && isPm) {
    ampm = "am";
  } else if (hours > 12) {
    hours -= 12;
  }
  const hStr = hours.toString();
  const mStr = mins < 10 ? "0" + mins : mins.toString();
  return `${hStr}:${mStr}${ampm}`;
}
function formatDisplayTimes(timesStr: string): string {
  if (!timesStr) return "";
  const parsed = parseEventTimes("", "", timesStr);
  return parsed.times;
}
function splitTimeRange(timesStr: string) {
  if (!timesStr) return { start: "", end: "" };
  const parsed = parseEventTimes("", "", timesStr);
  return { start: parsed.startTime, end: parsed.endTime };
}
function parseMinutesFromTimeStr(timeStr: string) {
  if (!timeStr) return 0;
  const lower = timeStr.toLowerCase().trim().replace(/\s+/g, "");
  const normalized = lower.replace(".", ":");
  const isPm = normalized.includes("pm");
  const isAm = normalized.includes("am");
  const t = normalized.replace("am", "").replace("pm", "");
  const parts = t.split(":");
  let hours = parseInt(parts[0], 10);
  let mins = parts.length > 1 ? parseInt(parts[1], 10) : 0;
  if (isNaN(hours)) return 0;
  if (hours >= 12 && hours <= 24 && !isAm && !isPm) {
    return hours * 60 + mins;
  }
  if (isPm && hours < 12) hours += 12;
  if (isAm && hours === 12) hours = 0;
  return hours * 60 + mins;
}
function getEventStartAndEndTimes(event: any) {
  let start = event.originalHeaders?.startTime || event.startTime || "";
  let end = event.originalHeaders?.endTime || event.endTime || "";
  let times = event.times || "";

  const parsed = parseEventTimes(start, end, times);
  return { start: parsed.startTime, end: parsed.endTime };
}
function getDisplayDate(data) {
  const evStart = data.startDate || data.originalHeaders && data.originalHeaders.startDate || "";
  const evEnd = data.endDate || data.originalHeaders && data.originalHeaders.endDate || "";
  if (!evStart) return "";
  if (evEnd && evEnd !== evStart) {
    try {
      const startD = new Date(evStart);
      const endD = new Date(evEnd);
      if (!isNaN(startD.getTime()) && !isNaN(endD.getTime())) {
        const midMs = startD.getTime() + (endD.getTime() - startD.getTime()) / 2;
        const midD = new Date(midMs);
        const y = midD.getFullYear();
        const m = String(midD.getMonth() + 1).padStart(2, "0");
        const d = String(midD.getDate()).padStart(2, "0");
        return `${y}-${m}-${d}`;
      }
    } catch (e) {
      console.error("Error calculating display date midpoint:", e);
    }
  }
  return evStart;
}
function getShortWeekdays(daysField) {
  if (!daysField) return "";
  let daysArr = [];
  if (Array.isArray(daysField)) {
    daysArr = daysField;
  } else if (typeof daysField === "string") {
    let cleaned = daysField.trim();
    if (cleaned.startsWith("[")) {
      try {
        const parsed = JSON.parse(cleaned.replace(/'/g, '"'));
        if (Array.isArray(parsed)) daysArr = parsed;
      } catch (e) {
        daysArr = cleaned.split(/,\s*/);
      }
    } else {
      daysArr = cleaned.split(/,\s*/);
    }
  }
  const shortMap = {
    "monday": "Mon",
    "tuesday": "Tue",
    "wednesday": "Wed",
    "thursday": "Thu",
    "friday": "Fri",
    "saturday": "Sat",
    "sunday": "Sun",
    "mon": "Mon",
    "tue": "Tue",
    "wed": "Wed",
    "thu": "Thu",
    "fri": "Fri",
    "sat": "Sat",
    "sun": "Sun"
  };
  const result = [];
  daysArr.forEach((d) => {
    const lower = d.toLowerCase().trim();
    if (shortMap[lower]) {
      result.push(shortMap[lower]);
    } else if (lower === "daily" || lower === "every day" || lower === "everyday") {
      result.push("day");
    } else {
      result.push(d.charAt(0).toUpperCase() + d.slice(1));
    }
  });
  if (result.length === 0) return "";
  if (result.includes("day")) return "Day";
  return result.join(", ");
}
function shortenWeekdays(str) {
  if (!str) return "";
  const replacements = [
    { full: /monday/gi, short: "Mon" },
    { full: /tuesday/gi, short: "Tue" },
    { full: /wednesday/gi, short: "Wed" },
    { full: /thursday/gi, short: "Thu" },
    { full: /friday/gi, short: "Fri" },
    { full: /saturday/gi, short: "Sat" },
    { full: /sunday/gi, short: "Sun" }
  ];
  let res = str;
  replacements.forEach(({ full, short }) => {
    res = res.replace(full, short);
  });
  return res;
}
function formatDailyDaysDisplay(daysVal) {
  if (!daysVal) return "Daily";
  let str = Array.isArray(daysVal) ? daysVal.join(", ") : String(daysVal).trim();
  if (!str) return "Daily";

  const lower = str.toLowerCase();
  if (lower.includes("except") || lower.includes("exc")) {
    const match = str.match(/(?:except|exc)\s+(.+)$/i);
    if (match) {
      const excPart = match[1].trim();
      const excDays = getShortWeekdays(excPart);
      return `Daily except ${excDays || excPart}`;
    }
  }

  const allWeekdaysOrdered = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const fullToShort = {
    "monday": "Mon", "tuesday": "Tue", "wednesday": "Wed", "thursday": "Thu", "friday": "Fri", "saturday": "Sat", "sunday": "Sun",
    "mon": "Mon", "tue": "Tue", "wed": "Wed", "thu": "Thu", "thurs": "Thu", "fri": "Fri", "sat": "Sat", "sun": "Sun"
  };

  let tokens = [];
  if (str.startsWith("[")) {
    try { tokens = JSON.parse(str.replace(/'/g, '"')); } catch(e) { tokens = str.split(/[\n,\s]+/); }
  } else {
    tokens = str.split(/[\n,\s]+/);
  }

  const activeDays = new Set();
  let isExplicitDaily = false;

  tokens.forEach(t => {
    const clean = t.trim().toLowerCase().replace(/[^a-z]/g, "");
    if (!clean) return;
    if (fullToShort[clean]) {
      activeDays.add(fullToShort[clean]);
    } else if (clean === "daily" || clean === "everyday" || clean === "day") {
      isExplicitDaily = true;
    }
  });

  if (isExplicitDaily && activeDays.size === 0) {
    return "Daily";
  }

  if (activeDays.size === 7 || activeDays.size === 0) {
    return "Daily";
  }

  const missingDays = allWeekdaysOrdered.filter(d => !activeDays.has(d));
  if (missingDays.length > 0 && missingDays.length <= 4) {
    return `Daily except ${missingDays.join(", ")}`;
  }

  const activeArr = allWeekdaysOrdered.filter(d => activeDays.has(d));
  return activeArr.length > 0 ? activeArr.join(", ") : "Daily";
}

function formatToShortDate(dateStr) {
  if (!dateStr) return "";
  const monthsFull = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const monthsShort = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  
  function formatSingleSegment(segment) {
    let s = segment.trim();
    
    // ISO YYYY-MM-DD
    let mIso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (mIso) {
      const year = parseInt(mIso[1], 10);
      const monthIndex = parseInt(mIso[2], 10) - 1;
      const day = parseInt(mIso[3], 10);
      const monthStr = monthsShort[monthIndex] || "";
      const yearShort = String(year).slice(-2);
      return `${day} ${monthStr}'${yearShort}`;
    }

    // DD-MM-YYYY
    let mIso2 = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (mIso2) {
      const day = parseInt(mIso2[1], 10);
      const monthIndex = parseInt(mIso2[2], 10) - 1;
      const year = parseInt(mIso2[3], 10);
      const monthStr = monthsShort[monthIndex] || "";
      const yearShort = String(year).slice(-2);
      return `${day} ${monthStr}'${yearShort}`;
    }

    // Try finding the year
    let year = "";
    let yearMatch = s.match(/\b(20\d{2})\b/);
    if (yearMatch) {
      year = yearMatch[1];
      s = s.replace(year, "").trim();
    }

    // Find the month name
    let monthStr = "";
    for (let i = 0; i < 12; i++) {
      const fullReg = new RegExp(`\\b${monthsFull[i]}\\b`, "i");
      const shortReg = new RegExp(`\\b${monthsShort[i]}\\b`, "i");
      if (fullReg.test(s) || shortReg.test(s)) {
        monthStr = monthsShort[i];
        s = s.replace(fullReg, "").replace(shortReg, "").trim();
        break;
      }
    }

    // Find the day (the remaining digits)
    let dayMatch = s.match(/\b(\d{1,2})\b/);
    let day = dayMatch ? dayMatch[1] : "";

    if (monthStr && day && year) {
      return `${parseInt(day, 10)} ${monthStr}'${year.slice(-2)}`;
    }

    // Fallback to standard JS Date parsing
    const d = new Date(segment.trim());
    if (!isNaN(d.getTime()) && segment.length >= 8 && /\d/.test(segment)) {
      return `${d.getDate()} ${monthsShort[d.getMonth()]}'${String(d.getFullYear()).slice(-2)}`;
    }

    return segment;
  }

  if (dateStr.includes(" to ")) {
    return dateStr.split(" to ").map(formatSingleSegment).join(" to ");
  }
  return formatSingleSegment(dateStr);
}

function formatDatesDisplay(data, categoryType) {
  if (categoryType === "weekly") {
    const daysVal = data.days || (data.originalHeaders && data.originalHeaders.days) || "";
    const shortDays = getShortWeekdays(daysVal);
    if (shortDays) {
      return shortDays;
    }
    return "Weekly";
  }

  if (categoryType === "daily") {
    const daysVal = data.days || (data.originalHeaders && data.originalHeaders.days) || "";
    return formatDailyDaysDisplay(daysVal);
  }

  const evStart = data.startDate || (data.originalHeaders && data.originalHeaders.startDate) || "";
  const evEnd = data.endDate || (data.originalHeaders && data.originalHeaders.endDate) || "";
  const isWeekdayStr = (s) => {
    if (!s) return false;
    const lower = s.toLowerCase().trim();
    const weekdays = [
      "monday",
      "tuesday",
      "wednesday",
      "thursday",
      "friday",
      "saturday",
      "sunday",
      "mon",
      "tue",
      "wed",
      "thu",
      "fri",
      "sat",
      "sun"
    ];
    return weekdays.includes(lower);
  };
  let parsedDates = [];
  if (data.dates) {
    if (Array.isArray(data.dates)) {
      parsedDates = data.dates.map(String);
    } else if (typeof data.dates === "string") {
      const cleaned = data.dates.trim();
      if (cleaned.startsWith("[")) {
        try {
          const parsed = JSON.parse(cleaned.replace(/'/g, '"'));
          if (Array.isArray(parsed)) parsedDates = parsed.map(String);
        } catch (e) {
          parsedDates = cleaned.split(/,\s*/);
        }
      } else if (cleaned !== "") {
        parsedDates = cleaned.split(/,\s*/);
      }
    }
  }

  let datesDisplay = "";
  if (evStart) {
    const readableStart = parseExcelDateToReadable(evStart);
    if (evEnd && evEnd !== evStart) {
      const readableEnd = parseExcelDateToReadable(evEnd);
      datesDisplay = `${readableStart} to ${readableEnd}`;
    } else {
      datesDisplay = readableStart;
    }
  } else if (data.dates) {
    datesDisplay = formatToShortDate(data.dates);
  } else if (parsedDates.length > 0) {
    const allWeekdays = parsedDates.every((d) => isWeekdayStr(d));
    if (!allWeekdays) {
      datesDisplay = parsedDates.join(", ");
    } else {
      datesDisplay = getShortWeekdays(parsedDates);
    }
  }

  return formatToShortDate(shortenWeekdays(datesDisplay));
}
function addDaysToIsoDate(dateStr: string, days: number): string {
  const m = String(dateStr || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return dateStr;
  const d = new Date(Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10) + days));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}
function isSingleSlotTimeRange(rawTimes: string): boolean {
  const s = String(rawTimes || "").trim().toLowerCase();
  if (!s) return true;
  if (s.includes(",") || s.includes(";") || /\band\/or\b/.test(s) || /\b(morning|afternoon|evening|night)\s*:/.test(s)) {
    return false;
  }
  const timeTokens = s.match(/\b\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)\b|\b\d{1,2}[:.]\d{2}\b/g) || [];
  return timeTokens.length <= 2;
}
function isCrossMidnightRange(start: string, end: string, rawTimes: string): boolean {
  if (!start || !end || !isValidTimeFormat(start) || !isValidTimeFormat(end)) return false;
  if (!isSingleSlotTimeRange(rawTimes)) return false;
  const startLower = start.toLowerCase();
  const endLower = end.toLowerCase();
  const startMin = parseMinutesFromTimeStr(start);
  const endMin = parseMinutesFromTimeStr(end);
  const isStartPm = startLower.includes("pm") || startMin >= 12 * 60;
  const isEndAm = endLower.includes("am") && endMin < 12 * 60;
  return isStartPm && isEndAm && endMin < startMin;
}
function getEffectiveEventEndDateTime(event: any): { endDate: string; endMins: number; isCrossMidnight: boolean } {
  const { start, end } = getEventStartAndEndTimes(event);
  const rawTimes = String(event?.times || "");
  const isoRe = /^\d{4}-\d{2}-\d{2}$/;
  const rawStart = String(event?.startDate || event?.originalHeaders?.startDate || "").trim();
  const rawEnd = String(event?.endDate || event?.originalHeaders?.endDate || "").trim();
  let startDate = isoRe.test(rawStart) ? rawStart : "";
  let endDate = isoRe.test(rawEnd) ? rawEnd : "";
  if (!endDate && event?.dates) {
    const parts = String(event.dates).split(" to ");
    const candidate = (parts[1] || parts[0] || "").trim();
    if (isoRe.test(candidate)) endDate = candidate;
  }

  let endMins = 17 * 60; // Default 5:00 PM for untimed events
  let isCrossMidnight = false;
  let durationCrossesMidnight = false;

  if (start && isValidTimeFormat(start)) {
    const startMin = parseMinutesFromTimeStr(start);
    if (end && isValidTimeFormat(end)) {
      let parsedEndMin = parseMinutesFromTimeStr(end);
      const startLower = start.toLowerCase();
      const endLower = end.toLowerCase();
      const isStartPm = startLower.includes("pm") || startMin >= 12 * 60;
      if (isStartPm && !endLower.includes("pm") && !endLower.includes("am")) {
        if (parsedEndMin < startMin) parsedEndMin += 12 * 60;
      } else if (parsedEndMin < startMin && !endLower.includes("am") && !endLower.includes("pm")) {
        parsedEndMin += 12 * 60;
      }
      isCrossMidnight = isCrossMidnightRange(start, end, rawTimes);
      endMins = parsedEndMin;
    } else {
      const calculatedEnd = calculateEndTimeIfMissing(start);
      if (calculatedEnd && isValidTimeFormat(calculatedEnd)) {
        const calcMins = parseMinutesFromTimeStr(calculatedEnd);
        if (calcMins < startMin) durationCrossesMidnight = true;
        endMins = calcMins;
      } else {
        const rawEndMin = startMin + 60;
        if (rawEndMin >= 24 * 60) {
          durationCrossesMidnight = true;
          endMins = rawEndMin - 24 * 60;
        } else {
          endMins = rawEndMin;
        }
      }
    }
  }

  const rollover = isCrossMidnight || durationCrossesMidnight;
  const category = String(event?.category || "").toLowerCase().trim();
  const scheduleType = String(event?.scheduleType || "").toLowerCase().trim();
  const daysStr = Array.isArray(event?.days) ? event.days.join(" ") : String(event?.days || "");
  const daysLower = daysStr.toLowerCase();
  const isRecurringNoEnd = daysLower.includes("daily") || daysLower.includes("every day") || daysLower.includes("everyday") ||
    category.includes("daily") || category.includes("weekly") || scheduleType === "weekly" || scheduleType === "recurring" || Boolean(daysStr.trim());

  let effectiveEndDate = "";
  if (endDate) {
    effectiveEndDate = (startDate && endDate === startDate && rollover) ? addDaysToIsoDate(endDate, 1) : endDate;
  } else if (startDate && !isRecurringNoEnd) {
    effectiveEndDate = rollover ? addDaysToIsoDate(startDate, 1) : startDate;
  }

  return { endDate: effectiveEndDate, endMins, isCrossMidnight: rollover };
}
function hasEventFullyEnded(event: any, dateStr: string, currentTime24: string): boolean {
  const eff = getEffectiveEventEndDateTime(event);
  if (!eff.endDate) return false;
  if (eff.endDate < dateStr) return true;
  if (eff.endDate > dateStr) return false;
  const currMins = parseMinutesFromTimeStr(currentTime24);
  return currMins > eff.endMins;
}
function isEventEnded(event, currentTime24, currentDateStr = "") {
  if (currentDateStr && hasEventFullyEnded(event, currentDateStr, currentTime24)) {
    return true;
  }
  const eff = getEffectiveEventEndDateTime(event);
  // If we're on the morning of the final endDate of a cross-midnight event, hasEventFullyEnded above already checked exact endMins.
  if (currentDateStr && eff.isCrossMidnight && (!eff.endDate || eff.endDate > currentDateStr)) {
    return false;
  }
  if (!currentDateStr && eff.isCrossMidnight) {
    return false;
  }
  const currMins = parseMinutesFromTimeStr(currentTime24);
  return currMins > eff.endMins;
}
function createSlug(title, id) {
  const safeTitle = (title || "event").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  return `${safeTitle}-${id}`;
}
function formatEventHTML(data) {
  const categoryType = getEventCategoryType(data);
  const datesDisplay = formatDatesDisplay(data, categoryType);
  let timeDisplay = formatDisplayTimes(data.times || "");
  if (!timeDisplay) {
    const { start, end } = getEventStartAndEndTimes(data);
    if (start && end) {
      timeDisplay = formatDisplayTimes(`${start} - ${end}`);
    } else if (start) {
      timeDisplay = start;
    } else if (end) {
      timeDisplay = formatDisplayTimes(end);
    }
  }
  let badgeLabel = data.category ? data.category.replace(" Events", "") : "";
  if (!badgeLabel) {
    badgeLabel = categoryType === "daily" ? "Daily" : categoryType === "weekly" ? "Weekly" : "Event";
  }
  let badgeBg = "rgba(124, 58, 237, 0.08)";
  let badgeColor = "#7c3aed";
  if (categoryType === "daily") {
    badgeBg = "rgba(16, 185, 129, 0.08)";
    badgeColor = "#10b981";
  } else if (categoryType === "weekly") {
    badgeBg = "rgba(59, 130, 246, 0.08)";
    badgeColor = "#3b82f6";
  }
  const slug = createSlug(data.title, data.uuid);
  const eventTitle = data.title || "Event";
  const row1Parts = [];
  if (timeDisplay) row1Parts.push(`\u23F0 ${timeDisplay}`);
  if (datesDisplay) row1Parts.push(`\u{1F4C5} ${datesDisplay}`);
  if (data.venue) row1Parts.push(`\u{1F4CD} ${data.venue}`);
  if (data.audience) row1Parts.push(`\u{1F4A1} ${data.audience}`);
  if (data.cost) row1Parts.push(`\u{1F4B0} ${data.cost}`);
  const row1 = row1Parts.join(" | ");
  return `<a href="/event/${slug}" target="_blank" style="text-decoration: none; color: inherit; display: block; margin-bottom: 16px; border-radius: 16px;"><div style="border: 1px solid var(--border); border-radius: 16px; background: var(--surface); box-shadow: var(--shadow); font-family: inherit; overflow: hidden; display: flex; flex-direction: column; cursor: pointer; transition: all 0.2s ease;"><div style="padding: 16px; display: flex; flex-direction: column; flex-grow: 1;"><div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; width: 100%;"><div style="display: flex; gap: 6px;"><span style="background: ${badgeBg}; color: ${badgeColor}; font-size: clamp(0.72rem, 0.69rem + 0.1vw, 0.77rem); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; padding: 3px 9px; border-radius: 99px;">${badgeLabel}</span></div><div style="color: #10b981; display: flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 50%; background: rgba(16, 185, 129, 0.08);"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><line x1="7" y1="17" x2="17" y2="7"></line><polyline points="7 7 17 7 17 17"></polyline></svg></div></div><h4 style="margin: 0 0 4px 0; font-size: clamp(1rem, 0.96rem + 0.24vw, 1.1rem); font-weight: 800; color: var(--text); line-height: 1.3; letter-spacing: -0.02em; padding: 0;">${eventTitle}</h4><div style="display: flex; flex-direction: column; gap: 6px; margin-bottom: 2px;"><div style="display: flex; align-items: center; gap: 6px; font-size: clamp(0.86rem, 0.83rem + 0.16vw, 0.94rem); color: var(--text-secondary); font-weight: 500;">${row1}</div></div></div></div></a>`;
}
function escapeAttr(str) {
  if (!str) return "";
  return str.toString().replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function formatEventMarkdown(data) {
  const categoryType = getEventCategoryType(data);
  const datesDisplay = formatDatesDisplay(data, categoryType);
  let timeDisplay = formatDisplayTimes(data.times || "");
  if (!timeDisplay) {
    const { start, end } = getEventStartAndEndTimes(data);
    if (start && end) {
      timeDisplay = formatDisplayTimes(`${start} - ${end}`);
    } else if (start) {
      timeDisplay = start;
    } else if (end) {
      timeDisplay = formatDisplayTimes(end);
    }
  }
  const idEsc = escapeAttr(data.uuid || data.id || "");
  const displayType = (data.type ? escapeAttr(data.type) : (categoryType === "daily" ? "Daily Event" : categoryType === "weekly" ? "Weekly Event" : "Event")).trim();
  const topBar = `<span class="ec-topbar"><span class="ec-type">${displayType}</span><span class="ec-date">${datesDisplay ? escapeAttr(datesDisplay) : ""}</span></span>`;
  const header = `${topBar}\n**[${(data.title || "Event").trim()}](#DETAILS::${idEsc})**`;
  const row1Parts = [];
  if (timeDisplay) {
    row1Parts.push(`⏰ ${timeDisplay}`);
  }
  if (data.venue) {
    row1Parts.push(`📍 ${data.venue}`);
  }
  if (data.audience || data.keyInfo) {
    row1Parts.push(`💡 Key Info: ${data.audience || data.keyInfo}`);
  }
  if (data.cost) {
    row1Parts.push(`💰 ${data.cost}`);
  }
  const row1 = row1Parts.join(" | ");
  const s = [header];
  if (row1) {
    s.push(row1);
  }
  return s.join("  \n");
}
function getEventCategoryType(event) {
  const category = (event.category || "").toLowerCase().trim();
  const days = (event.days || "").toLowerCase().trim();
  const scheduleType = (event.scheduleType || "").toLowerCase().trim();
  if (category.includes("daily") || category === "daily events") {
    return "daily";
  }
  if (category.includes("weekly") || category === "weekly events") {
    return "weekly";
  }
  if (category.includes("date") || category.includes("one-time")) {
    return "date-specific";
  }
  if (days.includes("daily") || days.includes("every day") || days.includes("everyday")) {
    return "daily";
  }
  if (scheduleType === "recurring") {
    return "weekly";
  }
  return "date-specific";
}
function getEventTimeString(ev) {
  const rawS = ev.startTime || (ev.originalHeaders && ev.originalHeaders.startTime) || "";
  const rawE = ev.endTime || (ev.originalHeaders && ev.originalHeaders.endTime) || "";
  const rawT = ev.times || (ev.originalHeaders && ev.originalHeaders.times) || "";
  const parsed = parseEventTimes(rawS, rawE, rawT);
  if (parsed.startTime) return parsed.startTime.trim().toLowerCase();
  if (parsed.times) {
    const match = parsed.times.match(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b/i);
    if (match) return match[0].trim().toLowerCase();
  }
  return "";
}
function getMinutesFromTimeString(t) {
  if (!t || t === "n/a" || t === "none" || t === "undefined" || t.toLowerCase().includes("appointment")) return 9999;
  const matchColon = t.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
  if (matchColon) {
    let hours = parseInt(matchColon[1], 10);
    let minutes = parseInt(matchColon[2], 10);
    let ampm = (matchColon[3] || "").toLowerCase();
    if (ampm === "pm" && hours < 12) hours += 12;
    if (ampm === "am" && hours === 12) hours = 0;
    if (!ampm) {
      if (hours < 7) hours += 12;
    }
    return hours * 60 + minutes;
  }
  const matchNoColon = t.match(/(\d{1,2})\s*(am|pm)/i);
  if (matchNoColon) {
    let hours = parseInt(matchNoColon[1], 10);
    let minutes = 0;
    let ampm = matchNoColon[2].toLowerCase();
    if (ampm === "pm" && hours < 12) hours += 12;
    if (ampm === "am" && hours === 12) hours = 0;
    return hours * 60 + minutes;
  }
  const matchNumbers = t.match(/(\d{1,2})/);
  if (matchNumbers) {
    let hours = parseInt(matchNumbers[1], 10);
    if (hours < 7) hours += 12;
    return hours * 60;
  }
  return 9999;
}
function compareDateAndTime(a, b) {
  const dateA = a.startDate || (a.originalHeaders && a.originalHeaders.startDate) || a.dates || "";
  const dateB = b.startDate || (b.originalHeaders && b.originalHeaders.startDate) || b.dates || "";
  if (dateA && dateB && dateA !== dateB) {
    return dateA.localeCompare(dateB);
  }
  const timeA = getEventTimeString(a);
  const timeB = getEventTimeString(b);
  const minsA = getMinutesFromTimeString(timeA);
  const minsB = getMinutesFromTimeString(timeB);
  if (minsA !== minsB) {
    return minsA - minsB;
  }
  return (a.title || "").localeCompare(b.title || "");
}
const compareStartTime = compareDateAndTime;

function getStartWeekday(startDayOrDate?: string): string {
  if (!startDayOrDate) return "mon";
  const s = startDayOrDate.trim().toLowerCase();
  const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const fullWeekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  for (let i = 0; i < 7; i++) {
    if (s === weekdays[i] || s === fullWeekdays[i]) return weekdays[i];
  }
  const parts = s.split("-");
  if (parts.length === 3) {
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    if (!isNaN(year) && !isNaN(month) && !isNaN(day)) {
      const d = new Date(year, month, day);
      return weekdays[d.getDay()];
    }
  }
  return "mon";
}

function getFirstDayIndex(daysVal: any, startDayOrDate: string = "mon"): number {
  const daysStr = (Array.isArray(daysVal) ? daysVal.join(" ") : String(daysVal || "")).toLowerCase();
  const allDays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const startWDay = getStartWeekday(startDayOrDate);
  const startIdx = allDays.indexOf(startWDay);
  const baseIdx = startIdx >= 0 ? startIdx : 1;
  const dynamicDayOrder: string[] = [];
  for (let i = 0; i < 7; i++) {
    dynamicDayOrder.push(allDays[(baseIdx + i) % 7]);
  }
  for (let i = 0; i < dynamicDayOrder.length; i++) {
    if (daysStr.includes(dynamicDayOrder[i])) return i;
  }
  return 99;
}

function compareWeeklyEvents(a: any, b: any, startDayOrDate: string = "mon"): number {
  const dayIndexA = getFirstDayIndex(a.days, startDayOrDate);
  const dayIndexB = getFirstDayIndex(b.days, startDayOrDate);
  if (dayIndexA !== dayIndexB) {
    return dayIndexA - dayIndexB;
  }
  const timeA = getEventTimeString(a);
  const timeB = getEventTimeString(b);
  const minsA = getMinutesFromTimeString(timeA);
  const minsB = getMinutesFromTimeString(timeB);
  if (minsA !== minsB) {
    return minsA - minsB;
  }
  return (a.title || "").localeCompare(b.title || "");
}

function formatCategorizedEvents(rawEvents, introText, showDailyPrompt = true, startDayOrDate = "mon") {
  if (!Array.isArray(rawEvents) || rawEvents.length === 0) {
    return "No upcoming events match the requested criteria.";
  }
  const dateSpecific = [];
  const weekly = [];
  const daily = [];
  rawEvents.forEach((ev) => {
    const catType = getEventCategoryType(ev);
    if (catType === "daily") {
      daily.push(ev);
    } else if (catType === "weekly") {
      weekly.push(ev);
    } else {
      dateSpecific.push(ev);
    }
  });
  dateSpecific.sort(compareDateAndTime);
  weekly.sort((a, b) => compareWeeklyEvents(a, b, startDayOrDate));
  daily.sort(compareDateAndTime);
  const formatEvent = formatEventMarkdown;
  let resultChunks = [];
  if (introText) {
    resultChunks.push(introText);
  }
  if (dateSpecific.length > 0) {
    resultChunks.push("\n### Date-specific Events");
    dateSpecific.forEach((ev) => {
      resultChunks.push(formatEvent(ev));
      resultChunks.push("");
    });
  }
  if (weekly.length > 0) {
    resultChunks.push("\n### Weekly Events");
    weekly.forEach((ev) => {
      resultChunks.push(formatEvent(ev));
      resultChunks.push("");
    });
  }
  if (daily.length > 0) {
    if (showDailyPrompt) {
      resultChunks.push("\n---");
      resultChunks.push("\u{1F4A1} **There are Daily Events Happening, would you like to see?**");
      resultChunks.push(`
<div style="margin-top: 12px; display: flex; gap: 8px;">
  <a href="#SHOWDAILY" style="display: inline-block; padding: 7px 16px; background-color: var(--accent); color: white; border-radius: 6px; text-decoration: none; font-weight: 500; font-size: clamp(0.84rem, 0.81rem + 0.14vw, 0.9rem); border: 1px solid var(--accent); cursor: pointer; text-align: center;">Yes, show daily events</a>
  <a href="#NODAILY" style="display: inline-block; padding: 7px 16px; background-color: transparent; color: var(--text-secondary); border-radius: 6px; text-decoration: none; font-weight: 500; font-size: clamp(0.84rem, 0.81rem + 0.14vw, 0.9rem); border: 1px solid var(--border); cursor: pointer; text-align: center;">No, thanks</a>
</div>
`);
    } else {
      resultChunks.push("\n### Daily Events");
      daily.forEach((ev) => {
        resultChunks.push(formatEvent(ev));
        resultChunks.push("");
      });
    }
  }
  if (dateSpecific.length === 0 && weekly.length === 0 && daily.length === 0) {
    return "No upcoming events match the requested criteria.";
  }
  return resultChunks.join("\n");
}
function formatDailyEventsOnly(rawEvents) {
  const daily = rawEvents.filter((ev) => getEventCategoryType(ev) === "daily");
  daily.sort(compareStartTime);
  if (daily.length === 0) {
    return "I couldn't find any daily events matching those criteria.";
  }
  const formatEvent = formatEventMarkdown;
  let resultChunks = ["### Daily Events\n"];
  daily.forEach((ev) => {
    resultChunks.push(formatEvent(ev));
    resultChunks.push("");
  });
  return resultChunks.join("\n");
}
function getUpcomingDateForWeekday(weekdayName: string, todayDateStr: string): string {
  try {
    const parts = todayDateStr.split("-");
    if (parts.length !== 3) return "";
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    const d = new Date(year, month, day);

    const weekdaysMap: Record<string, number> = {
      "sunday": 0, "sun": 0,
      "monday": 1, "mon": 1,
      "tuesday": 2, "tue": 2,
      "wednesday": 3, "wed": 3,
      "thursday": 4, "thu": 4,
      "friday": 5, "fri": 5,
      "saturday": 6, "sat": 6
    };

    const targetIdx = weekdaysMap[weekdayName.toLowerCase().trim()];
    if (targetIdx !== undefined) {
      const currentIdx = d.getDay();
      let daysToAdd = targetIdx - currentIdx;
      if (daysToAdd < 0) {
        daysToAdd += 7;
      }
      d.setDate(d.getDate() + daysToAdd);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const r = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${r}`;
    }
  } catch (e) {
    console.error("Error in getUpcomingDateForWeekday:", e);
  }
  return "";
}

async function searchAurovilleEvents(searchQuery, specificity, filterDay, filterDate, filterStartDate, filterEndDate, filterTimeAfter, returnRaw, timeZone, filterTimeBefore = "") {
  const timeInfo = getCurrentTimeInfo(timeZone);
  try {
    const colRef = collection(db, "events");
    const snapshot = await getDocs(colRef);
    let events = snapshot.docs.map((docSnap) => ({ uuid: docSnap.id, ...docSnap.data() } as any));

    // Filter out hidden events (hidden by admin)
    events = events.filter((data) => data.hidden !== true && data.hidden !== "true");

    // Filter out past events for public search and chat using combined endDate + endTime
    const todayStr = timeInfo.dateStr; // "YYYY-MM-DD"
    events = events.filter((data) => !hasEventFullyEnded(data, todayStr, timeInfo.time24));

    const getWeekdayFromDateStr = (dateStr) => {
      try {
        const parts = dateStr.split("-");
        if (parts.length === 3) {
          const year = parseInt(parts[0], 10);
          const month = parseInt(parts[1], 10) - 1;
          const day = parseInt(parts[2], 10);
          const d = new Date(year, month, day);
          const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
          return weekdays[d.getDay()];
        }
      } catch (e) {
        console.error("Error parsing date for weekday", e);
      }
      return "";
    };

    // 1. Apply time filter
    if (filterTimeAfter || filterTimeBefore) {
      const afterMins = filterTimeAfter ? parseMinutesFromTimeStr(filterTimeAfter) : null;
      const beforeMins = filterTimeBefore ? parseMinutesFromTimeStr(filterTimeBefore) : null;
      events = events.filter((data) => {
        const timeStr = getEventTimeString(data);
        const evMins = timeStr ? getMinutesFromTimeString(timeStr) : 9999;
        if (!timeStr || evMins === 9999) {
          // Treat untimed / "By Appointment" events as running all day, except after 9:00 PM
          if (afterMins !== null && afterMins >= 21 * 60) return false;
          return true;
        }
        if (afterMins !== null && evMins < afterMins) return false;
        if (beforeMins !== null && evMins >= beforeMins) return false;
        return true;
      });
    }

    // 2. Apply date / day filter FIRST before vector slicing
    if (filterDay && !filterDate) {
      filterDate = getUpcomingDateForWeekday(filterDay, timeInfo.dateStr);
    }

    // 2a. Apply Multi-Day Date Range Filter (e.g. Next Week / This Weekend)
    if (filterStartDate && filterEndDate) {
      // Build array of all matching weekdays within the start/end date range
      const rangeWeekdays: string[] = [];
      try {
        const dStart = new Date(filterStartDate);
        const dEnd = new Date(filterEndDate);
        const daysMap = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
        const fullDaysMap = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
        
        for (let d = new Date(dStart); d <= dEnd; d.setDate(d.getDate() + 1)) {
          rangeWeekdays.push(daysMap[d.getDay()]);
          rangeWeekdays.push(fullDaysMap[d.getDay()]);
        }
      } catch (e) {}

      events = events.filter((data) => {
        const evStart = data.startDate || (data.originalHeaders && data.originalHeaders.startDate) || "";
        const evEnd = data.endDate || (data.originalHeaders && data.originalHeaders.endDate) || evStart;

        const categoryType = getEventCategoryType(data);
        if (categoryType === "daily") return true;

        // 1. Check overall date range window
        if (evStart && !(evStart <= filterEndDate && evEnd >= filterStartDate)) {
          return false;
        }

        // 2. For weekly/recurring events, verify their 'days' match the weekdays in the range
        const daysLower = (Array.isArray(data.days) ? data.days.join(" ") : String(data.days || "")).toLowerCase();
        if (categoryType === "weekly" || (daysLower && daysLower.trim() !== "")) {
          if (rangeWeekdays.length > 0) {
            const matchesDayInRange = rangeWeekdays.some((wDay) => daysLower.includes(wDay));
            if (!matchesDayInRange) {
              return false; // Skip events (e.g., Monday-only events) that don't occur on Sat/Sun
            }
          }
        }

        return true;
      });
    }

    if (filterDate) {
      const targetDay = getWeekdayFromDateStr(filterDate);
      const targetDayShortMap: Record<string, string> = {
        "Monday": "mon", "Tuesday": "tue", "Wednesday": "wed", "Thursday": "thu", "Friday": "fri", "Saturday": "sat", "Sunday": "sun"
      };
      const targetDayShort = targetDay ? targetDayShortMap[targetDay] : "";

      events = events.filter((data) => {
        const daysStr = Array.isArray(data.days) ? data.days.join(" ") : String(data.days || "");
        const daysLower = daysStr.toLowerCase();
        const catStr = String(data.category || "").toLowerCase().trim();
        const schedStr = String(data.scheduleType || "").toLowerCase().trim();
        const categoryType = getEventCategoryType(data);
        const isDaily = daysLower.includes("daily") || daysLower.includes("every day") || daysLower.includes("everyday") || catStr === "daily events" || categoryType === "daily";
        const isWeekly = catStr === "weekly events" || schedStr === "recurring" || categoryType === "weekly";
        
        let isDateMatch = false;
        const evStart = data.startDate || (data.originalHeaders && data.originalHeaders.startDate) || "";
        const evEnd = data.endDate || (data.originalHeaders && data.originalHeaders.endDate) || "";

        let isWithinDateRange = true;
        if (evStart) {
          if (filterDate < evStart) {
            isWithinDateRange = false;
          }
          if (evEnd) {
            if (filterDate > evEnd) {
              isWithinDateRange = false;
            }
          } else {
            // No endDate
            if (!isDaily && !isWeekly) {
              // For one-time (date-specific) events, if no endDate, must match exactly
              if (filterDate !== evStart) {
                isWithinDateRange = false;
              }
            }
          }
        }

        if (isWithinDateRange) {
          if (isDaily) {
            isDateMatch = true;
          } else if (isWeekly || (daysLower && daysLower.trim() !== "")) {
            if (targetDay && (daysLower.includes(targetDay.toLowerCase()) || (targetDayShort && daysLower.includes(targetDayShort)))) {
              isDateMatch = true;
            } else if (
              !daysLower.includes("monday") && !daysLower.includes("tuesday") && !daysLower.includes("wednesday") && !daysLower.includes("thursday") && !daysLower.includes("friday") && !daysLower.includes("saturday") && !daysLower.includes("sunday") &&
              !daysLower.includes("mon") && !daysLower.includes("tue") && !daysLower.includes("wed") && !daysLower.includes("thu") && !daysLower.includes("fri") && !daysLower.includes("sat") && !daysLower.includes("sun")
            ) {
              isDateMatch = true;
            }
          } else {
            isDateMatch = true;
          }
        } else {
          // If a structured date was present but filterDate is out of bounds, we do not fall back to other text matching
          return false;
        }

        // Only do fallback matching if evStart is empty and isDateMatch hasn't been set
        if (!evStart && !isDateMatch) {
          if (isDaily) {
            isDateMatch = true;
          } else if (isWeekly) {
            if (targetDay && (daysLower.includes(targetDay.toLowerCase()) || (targetDayShort && daysLower.includes(targetDayShort)))) {
              isDateMatch = true;
            }
          } else {
            // Date-specific events
            const datesField = Array.isArray(data.dates) ? data.dates.join(" ") : String(data.dates || "");
            const startDateMeta = Array.isArray(data.start_date_meta) ? data.start_date_meta.join(" ") : String(data.start_date_meta || "");
            const combinedDatesText = `${datesField} ${startDateMeta}`.toLowerCase();

            if (combinedDatesText.includes(filterDate)) {
              isDateMatch = true;
            } else {
              try {
                const parts = filterDate.split("-");
                if (parts.length === 3) {
                  const monthNum = parseInt(parts[1], 10);
                  const dayNum = parseInt(parts[2], 10);
                  const monthNames = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
                  const fullMonthNames = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
                  const mShort = monthNames[monthNum - 1];
                  const mFull = fullMonthNames[monthNum - 1];
                  const padDay = dayNum < 10 ? `0${dayNum}` : `${dayNum}`;
                  const padMonth = monthNum < 10 ? `0${monthNum}` : `${monthNum}`;
                  const variants = [
                    `${dayNum} ${mShort}`, `${padDay} ${mShort}`,
                    `${dayNum} ${mFull}`, `${padDay} ${mFull}`,
                    `${padDay}/${padMonth}/${parts[0]}`, `${dayNum}/${monthNum}/${parts[0]}`,
                    `${padDay}-${padMonth}-${parts[0]}`, `${dayNum}-${monthNum}-${parts[0]}`
                  ];
                  for (const v of variants) {
                    if (combinedDatesText.includes(v)) {
                      isDateMatch = true;
                      break;
                    }
                  }
                }
              } catch (e) {}
            }
          }
        }

        if (isDateMatch && filterDate === timeInfo.dateStr) {
          if (isEventEnded(data, timeInfo.time24, timeInfo.dateStr)) {
            console.log(`[FILTER] [Already Ended] Event "${data.title}" (ID: ${data.uuid || data.id || "N/A"}) removed bcs it has already ended today. Today: ${timeInfo.dateStr} ${timeInfo.time24}, Event timings: ${data.times || data.startTime || ""}`);
            isDateMatch = false;
          }
        }
        return isDateMatch;
      });
    } else if (filterDay) {
      events = events.filter((data) => {
        if (hasEventFullyEnded(data, timeInfo.dateStr, timeInfo.time24)) {
          return false;
        }
        const daysLower = (data.days || "").toLowerCase();
        const isDaily = daysLower.includes("daily") || daysLower.includes("every day") || daysLower.includes("everyday") || data.category === "Daily Events";
        let isMatch = isDaily || daysLower.includes(filterDay.toLowerCase());
        if (isMatch && timeInfo.weekday.toLowerCase() === filterDay.toLowerCase()) {
          if (isEventEnded(data, timeInfo.time24, timeInfo.dateStr)) {
            console.log(`[FILTER] [Already Ended] Event "${data.title}" (ID: ${data.uuid || data.id || "N/A"}) removed bcs it has already ended on this weekday. Time: ${timeInfo.time24}, Event timings: ${data.times || data.startTime || ""}`);
            isMatch = false;
          }
        }
        return isMatch;
      });
    }

    // 3. Perform vector search / ranking if query is provided for specific searches
    if (searchQuery && specificity === "specific") {
      try {
        const embedRes = await ai.models.embedContent({
          model: "gemini-embedding-2",
          contents: searchQuery,
          config: { outputDimensionality: 768 }
        });
        const queryVector = embedRes.embeddings?.[0]?.values;
        if (queryVector) {
          for (const event of events) {
            let eventVector = event.embeddingVector;
            if (eventVector && typeof eventVector.toArray === "function") {
              eventVector = eventVector.toArray();
            }
            if (Array.isArray(eventVector) && eventVector.length === queryVector.length) {
              event.similarityScore = cosineSimilarity(queryVector, eventVector);
            } else {
              event.similarityScore = -1;
            }
          }
          events.sort((a, b) => (b.similarityScore || -1) - (a.similarityScore || -1));
          events = events.slice(0, 22);
        }
      } catch (err) {
        console.error("Embedding search failed:", err);
      }
    }
    if (returnRaw) {
      return events;
    }
    if (events.length === 0) {
      return "I couldn't find any upcoming events matching those criteria.";
    }
    let out = [];
    events.forEach((data, index) => {
      out.push(formatEventMarkdown(data));
      out.push("");
    });
    return out.join("\n");
  } catch (err) {
    console.error("Firebase fetch error", err);
    return "Database query failed.";
  }
}
async function getEventDetails(eventId) {
  try {
    const docSnap = await getDoc(doc(db, "events", eventId));
    if (!docSnap.exists()) return "⚠️ **Details not found.**";
    const data = docSnap.data();
    const header = [];
    header.push(`### ${data.title}`);
    if (data.type || data.category) header.push(`_${data.type || data.category}_`);
    const details = [];
    if (data.dates || data.days) details.push(`**Date:** ${data.dates || data.days}`);
    if (data.times) details.push(`**Time:** ${data.times}`);
    if (data.venue) details.push(`**Location:** ${data.venue}`);
    if (data.cost) details.push(`**Cost/Contribution:** ${data.cost}`);
    if (data.audience) details.push(`**Key info:** ${data.audience}`);
    if (data.contact) details.push(`**Phone:** ${data.contact}`);
    if (data.email) details.push(`**Email:** ${data.email}`);
    if (data.whatsapp) {
      const waNumber = data.whatsapp.replace(/[^0-9]/g, "");
      details.push(`\u{1F4AC} [Message on WhatsApp](https://wa.me/${waNumber})`);
    }
    if (data.website) details.push(`\u{1F517} [Official Website](${data.website.startsWith("http") ? data.website : "https://" + data.website})`);
    if (data.description) details.push(`**Description:**
${data.description}`);
    if (data.posterUrl && data.posterUrl.includes("firebasestorage.googleapis.com")) details.push(`\u{1F517} [View Image](${data.posterUrl})`);
    return `${header.join("\n\n")}

${details.join("\n\n")}`;
  } catch (e) {
    return "Error loading details.";
  }
}
function getCurrentTimeInfo(userTimeZone) {
  const tz = userTimeZone || "Asia/Kolkata";
  const options = { timeZone: tz };
  const d = /* @__PURE__ */ new Date();
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true
  });
  const timeFormatter24 = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
  const time24 = timeFormatter24.format(d);
  const parts = formatter.formatToParts(d);
  let day = "", month = "", year = "", weekday = "", time = "";
  for (const part of parts) {
    if (part.type === "day") day = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "year") year = part.value;
    else if (part.type === "weekday") weekday = part.value;
  }
  return { dateStr: `${year}-${month}-${day}`, weekday, time24, formattedNow: d.toLocaleString("en-US", { ...options, dateStyle: "full", timeStyle: "short" }) };
}
async function handleStreamingChat(message, ws, chatHistory, timeZone) {
  try {
    const timeInfo = getCurrentTimeInfo(timeZone);
    ws.send(JSON.stringify({ type: "status", status: "Analyzing query..." }));
    const TWENTY_HOURS_MS = 20 * 60 * 60 * 1000;
    const now = Date.now();
    const recentHistory = chatHistory
        .filter((m: any) => !m.timestamp || (now - m.timestamp < TWENTY_HOURS_MS))
        .slice(-5);
    const historyText = recentHistory.map((h) => `${h.role === "user" ? "User" : "Assistant"}: ${h.text}`).join("\n");
    const classifierPrompt = `
        You are an AI assistant designed to classify user queries for AuroConnect, an overall guide for Auroville that provides information about both Events and General Knowledge.
        Today's date is: ${timeInfo.formattedNow}.

        Recent Chat History (for context):
        ${historyText || "No previous history."}

        Analyze the user query: "${message}" (use history for context if the query is a follow-up or ambiguous)
        
        Categorize it into one of these buckets:
        "A": Broad event/activity search based on date and/or time ONLY. The user wants to see what events, activities, or happenings are taking place for a given date or time without specifying any specific topic, category, venue, location, organizer, or person name (e.g. "What's happening tomorrow?", "events tomorrow after 5pm", "activities today", "what's happening on Saturday").
             CRITICAL: If the user query is strictly date and/or time specific without any specific topic words (like dance, yoga, music, movie, concert) AND without any specific venue, location, organizer, or person name, choose Bucket A!
             CRITICAL: If the user is responding to a clarifying question about a specific topic from history (e.g. they say "event" or "yes" or "events" after we asked "Would you like general info about Matrimandir, or events?"), choose Bucket B!
        "B": Specific event search. The user explicitly asks for events, workshops, or classes about a specific topic, OR at/by a specific venue, location, organizer, teacher, or person, OR implies one based on the recent chat history context. Example: "Yoga classes on Friday", "Sound healing events", "Are there any music concerts today?", "Events at Vérité in January", "Cinema Paradiso tomorrow".
             CRITICAL: If the query refers to a treatment, therapy, class, workshop, active practice, or wellness session (such as massage, yoga, sound healing, pilates, or meditation), you MUST classify it as "B" (Specific Event Search) instead of "C", even if they only typed a single keyword like "massage", "yoga", "sound healing", or "meditation" without explicitly writing "class" or "event".
             CRITICAL: If the query is a follow-up about a topic from history, you MUST classify it as "B" and construct a search_query combining the topic and event keyword (e.g. "Matrimandir events").
        "C": General information, facts, services, or conversational questions. Use this for places (e.g., "Matrimandir"), services (e.g., "bus service", "volunteering"), or broad topics. IF THE CURRENT QUERY IS AMBIGUOUS (and not an active practice/treatment like massage, yoga, sound healing, meditation), classify it as "C".

        CRITICAL FILTERING RULES:
        1. Only populate "filter_date", "filter_day", "filter_time_after", and "filter_time_before" if they are EXPLICITLY mentioned or clearly requested in the query or history context.
        2. If the user asks for a specific topic (e.g. "sound healing", "yoga") WITHOUT specifying a date, day of the week, or time, you MUST leave "filter_date", "filter_day", "filter_time_after", and "filter_time_before" empty or null. DO NOT automatically assume today's date or today's day of the week!

        Return ONLY a valid JSON object matching this schema:
        {
            "bucket": "A", 
            "search_query": "Cleaned, expanded query for semantic DB search. Combine context from chat history and the current query to make a detailed search string (REQUIRED for all buckets).",
            "intro_text": "A strictly objective, direct, and factual one-sentence introduction (e.g., 'Here are the upcoming sound healing events:' or 'Here are the events for tomorrow:'). DO NOT include any conversational fluff, polite fillers, greeting words, or open-ended questions. Keep it direct and factual.",
            "filter_date": "YYYY-MM-DD. CRITICAL: Only populate if a single specific date (like 'today', 'tomorrow', '18 Sep') is requested.",
            "filter_start_date": "YYYY-MM-DD. CRITICAL: Populate start date if a date range (like 'next week', 'this weekend', 'next 5 days') is requested.",
            "filter_end_date": "YYYY-MM-DD. CRITICAL: Populate end date if a date range (like 'next week', 'this weekend', 'next 5 days') is requested.",
            "filter_day": "Monday, Tuesday, etc. CRITICAL: Only populate if a single specific day of the week is explicitly requested.",
            "filter_time_after": "HH:MM (24-hour lower bound, e.g., morning=00:00, afternoon=12:00, evening=17:00, night=20:00, after 5pm=17:00).",
            "filter_time_before": "HH:MM (24-hour upper bound, e.g., morning=12:00, afternoon=17:00, before 2pm=14:00)."
        }`;
    const classRes = await ai.models.generateContent({
      model: MODEL,
      contents: classifierPrompt,
      config: {
        // Not perfectly supported in all gemini models via sdk but standard usage is to ask for JSON
        temperature: 0.1,
        responseMimeType: "application/json"
      }
    });
    let bucket = "C", searchQuery = message, introText = "Here is what I found:", filterDate = "", filterStartDate = "", filterEndDate = "", filterDay = "", filterTimeAfter = "", filterTimeBefore = "";
    try {
      const parsed = JSON.parse(classRes.text || "{}");
      bucket = parsed.bucket || "C";
      searchQuery = parsed.search_query || message;
      introText = parsed.intro_text || "";
      filterDate = parsed.filter_date || "";
      filterStartDate = parsed.filter_start_date || "";
      filterEndDate = parsed.filter_end_date || "";
      filterDay = parsed.filter_day || "";
      filterTimeAfter = parsed.filter_time_after || "";
      filterTimeBefore = parsed.filter_time_before || "";
    } catch {
    }

    console.log(`\n=================== [CHAT WS REQUEST] ===================`);
    console.log(`User Query: "${message}"`);
    console.log(`Selected Bucket: "${bucket}"`);
    console.log(`Search Query / Parameters: ${JSON.stringify({ searchQuery, filterDate, filterStartDate, filterEndDate, filterDay, filterTimeAfter, filterTimeBefore })}`);

    if (bucket === "A") {
      ws.send(JSON.stringify({ type: "status", status: "Searching events" }));
      const rawEvents = await searchAurovilleEvents(searchQuery, "broad", filterDay, filterDate, filterStartDate, filterEndDate, filterTimeAfter, true, timeZone, filterTimeBefore);

      let botReply = "";
      if (Array.isArray(rawEvents)) {
        console.log(`[Bucket A] Matched ${rawEvents.length} events:`);
        rawEvents.forEach((ev, i) => {
          console.log(`  ${i+1}. Title: "${ev.title || 'Untitled'}", Start Date: ${ev.startDate || 'N/A'}, End Date: ${ev.endDate || 'N/A'}, Time: ${ev.times || ev.startTime || 'N/A'}`);
        });
        const output = formatCategorizedEvents(rawEvents, introText, true, filterStartDate || filterDate || filterDay);
        botReply = output;
      } else {
        botReply = "No upcoming events match the requested criteria.";
      }
      ws.send(JSON.stringify({ type: "status", status: "" }));
      ws.send(JSON.stringify({ type: "start_stream" }));
      ws.send(JSON.stringify({ type: "stream_chunk", chunk: botReply }));
      chatHistory.push({ role: "user", text: message, timestamp: Date.now() });
      chatHistory.push({ role: "model", text: botReply, timestamp: Date.now() });
    } else if (bucket === "B") {
      ws.send(JSON.stringify({ type: "status", status: "Extracting top matches" }));
      const rawEvents = await searchAurovilleEvents(searchQuery, "specific", filterDay, filterDate, filterStartDate, filterEndDate, filterTimeAfter, true, timeZone, filterTimeBefore);
      let botReply = "";

      if (!Array.isArray(rawEvents) || rawEvents.length === 0) {
        console.log(`[Bucket B] No matching events found.`);
        botReply = "I couldn't find any upcoming events matching those criteria.";
      } else {
        console.log(`[Bucket B] Chunks or events sent to AI:`);
        rawEvents.forEach((ev, i) => {
          console.log(`  ${i+1}. Title: "${ev.title || 'Untitled'}", Start Date: ${ev.startDate || 'N/A'}, End Date: ${ev.endDate || 'N/A'}, Time: ${ev.times || ev.startTime || 'N/A'}`);
        });
        const eventSummaries = rawEvents.map((ev) => {
          const id = ev.uuid || ev.id || "";
          const title = ev.title || "";
          const type = ev.type || "";
          const category = ev.category || "";
          const dateOrDay = ev.dates || ev.days || ev.startDate || "";
          const time = ev.times || ev.startTime || "";
          const location = ev.venue || "";
          const keyInfo = ev.audience || "";
          const cost = ev.cost || "";
          const descSnippet = ev.description ? String(ev.description).slice(0, 150).replace(/\n+/g, " ") : "";
          return {
            id,
            title,
            type,
            category,
            dateOrDay,
            time,
            location,
            keyInfo,
            cost,
            snippet: descSnippet
          };
        });

        const curationPrompt = `
You are an expert AI event curator for Auroville.
User Query: "${message}"
Today's Date: ${timeInfo.formattedNow}

Candidate Events:
${JSON.stringify(eventSummaries, null, 2)}

Based strictly on the User Query, carefully filter these candidate events to select ONLY the ones that match the requested topic or intent (e.g. if the user asks for Yoga, select only Yoga event IDs).

Return ONLY a valid JSON object matching this schema:
{
  "selected_ids": ["array of matching event IDs"],
  "intro_text": "Review this draft intro: '${introText}'. Keep the same short, direct, and factual tone. Use it only if it accurately describes the exact events in selected_ids; otherwise, make the smallest edit needed so it truthfully reflects what was actually selected (without copying the draft blindly)."
}

If no candidate events match the requested topic, return:
{
  "selected_ids": [],
  "intro_text": ""
}
Do not include any conversational fluff, Markdown formatting outside JSON, or text outside the JSON object.
`;

        const res = await ai.models.generateContent({
          model: MODEL,
          contents: [
            ...recentHistory.map((h) => ({ role: h.role, parts: [{ text: h.text }] })),
            { role: "user", parts: [{ text: curationPrompt }] }
          ],
          config: {
            temperature: 0.1,
            responseMimeType: "application/json"
          }
        });

        let selectedIds: string[] = [];
        let customIntro = introText;
        try {
          const parsed = JSON.parse(res.text || "{}");
          selectedIds = Array.isArray(parsed.selected_ids) ? parsed.selected_ids : [];
          if (parsed.intro_text && typeof parsed.intro_text === "string" && parsed.intro_text.trim()) {
            customIntro = parsed.intro_text.trim();
          }
        } catch (e) {
          console.error("Failed to parse Bucket B curation response:", e);
        }

        let matchedEvents = selectedIds
          .map((id) => rawEvents.find((ev) => (ev.uuid || ev.id) === id))
          .filter(Boolean);

        if (matchedEvents.length === 0) {
          botReply = "No matching events found.";
        } else {
          botReply = formatCategorizedEvents(matchedEvents, customIntro, false);
        }
      }

      ws.send(JSON.stringify({ type: "status", status: "" }));
      ws.send(JSON.stringify({ type: "start_stream" }));
      ws.send(JSON.stringify({ type: "stream_chunk", chunk: botReply }));
      chatHistory.push({ role: "user", text: message, timestamp: Date.now() });
      chatHistory.push({ role: "model", text: botReply, timestamp: Date.now() });
    } else {
      ws.send(JSON.stringify({ type: "status", status: "Processing general question..." }));
      let knowledgeContext = "";
      try {
        let queryEmbedding = null;
        try {
          const embedRes = await ai.models.embedContent({
            model: "gemini-embedding-2",
            contents: searchQuery || message,
            config: { outputDimensionality: 768 }
          });
          queryEmbedding = embedRes.embeddings?.[0]?.values || null;
        } catch (embedErr) {
          console.error("Failed to generate query embedding for chat:", embedErr);
        }
        const knowledgeCol = collection(db, "knowledge");
        const knowledgeSnap = await getDocs(knowledgeCol);
        if (!knowledgeSnap.empty) {
          const docs = knowledgeSnap.docs.map((docSnap) => {
            const data = docSnap.data();
            return {
              filename: data.filename || "Unknown",
              text: data.text || "",
              embeddingVector: data.embeddingVector || null,
              chunkIndex: data.chunkIndex || 0
            };
          });
          if (queryEmbedding) {
            console.log(`[RAG] queryEmbedding generated with length ${queryEmbedding.length}`);
            const scoredDocs = docs.map((doc2) => {
              let score = 0;
              if (doc2.embeddingVector) {
                let docVec = doc2.embeddingVector;
                if (docVec && typeof docVec.toArray === "function") {
                  docVec = docVec.toArray();
                }
                if (Array.isArray(docVec) && docVec.length === queryEmbedding.length) {
                  score = cosineSimilarity(queryEmbedding, docVec);
                }
              }
              return { ...doc2, score };
            });
            scoredDocs.sort((a, b) => b.score - a.score);
            const topChunks = scoredDocs.slice(0, 12);
            console.log(`[RAG] Top retrieved chunks (before neighbor expansion, k=12):`);
            topChunks.forEach((c, idx) => {
              const textPreview = c.text ? c.text.substring(0, 120).replace(/\n/g, ' ') + '...' : '';
              console.log(`  ${idx+1}. File: "${c.filename}", Chunk Index: ${c.chunkIndex}, Score: ${c.score.toFixed(4)}, Preview: "${textPreview}"`);
            });

            const chunksToInclude = /* @__PURE__ */ new Set();
            const docMap = /* @__PURE__ */ new Map();
            docs.forEach((doc2) => {
              const key = `${doc2.filename}_${doc2.chunkIndex}`;
              docMap.set(key, doc2);
            });
            const finalChunks = [];
            const addedKeys = /* @__PURE__ */ new Set();
            topChunks.forEach((chunk) => {
              const indices = [chunk.chunkIndex - 1, chunk.chunkIndex, chunk.chunkIndex + 1];
              indices.forEach((idx) => {
                const key = `${chunk.filename}_${idx}`;
                if (!addedKeys.has(key) && docMap.has(key)) {
                  addedKeys.add(key);
                  finalChunks.push(docMap.get(key));
                }
              });
            });

            console.log(`[RAG] Expanded final chunks sent to AI (Total: ${finalChunks.length}):`);
            finalChunks.forEach((c, idx) => {
              const textPreview = c.text ? c.text.substring(0, 120).replace(/\n/g, ' ') + '...' : '';
              console.log(`  ${idx+1}. File: "${c.filename}", Chunk Index: ${c.chunkIndex}, Preview: "${textPreview}"`);
            });

            const chunksByFile: Record<string, any[]> = {};
            finalChunks.forEach((c) => {
              if (!chunksByFile[c.filename]) chunksByFile[c.filename] = [];
              chunksByFile[c.filename].push(c);
            });
            knowledgeContext = Object.entries(chunksByFile).map(([filename, fileChunks]) => {
              fileChunks.sort((a, b) => a.chunkIndex - b.chunkIndex);
              const combinedText = fileChunks.map((c) => `[Chunk ${c.chunkIndex}]
${c.text}`).join("\n...\n");
              return `DOCUMENT: ${filename}
${combinedText}`;
            }).join("\n\n---\n\n");
          }
        }
      } catch (e) {
        console.error("Error fetching knowledge docs", e);
      }
      const fullPrompt = `You are an AI assistant for AuroConnect, an overall guide to Auroville. The user asked a general question or provided an unstructured/ambiguous query.

Use the following provided reference documents to inform your answer. If the answer is not in the documents, try your best to answer generally, but prioritize the reference documents.

CRITICAL INSTRUCTIONS FOR BUCKET C:
1. Handling Ambiguity: If the query is ambiguous (e.g., the user just types a single topic like "Matrimandir" or "volunteering" and it is unclear if they want general info or active events), you MUST:
   - Provide a brief, general answer based on the reference documents.
   - Ask exactly one or two specific, clear questions to clarify whether they are looking for general information or active events (e.g., "Would you like general information about Matrimandir, or are you looking for events happening there?").
2. Handling Unambiguous Queries: If the query is clear and unambiguous (e.g., they ask "When was Auroville founded?", "What are the timings for Matrimandir?", or ask for specific event details), you MUST:
   - Provide the exact information directly.
   - Do NOT ask any follow-up questions, do NOT include conversational prolonging, and do NOT try to keep the conversation going. Keep it clean and complete.

### REFERENCE DOCUMENTS ###
${knowledgeContext}

### USER QUERY ###
${message}

### DETAILED CONTEXT / CLARIFIED INTENT ###
${searchQuery || message}`;

      const res = await ai.models.generateContent({
        model: MODEL,
        contents: [
          ...recentHistory.map((h) => ({ role: h.role, parts: [{ text: h.text }] })),
          { role: "user", parts: [{ text: fullPrompt }] }
        ],
        config: {
          temperature: 0.2
        }
      });
      let textAccumulator = res.text || "";
      textAccumulator = textAccumulator.replace(/\\\[/g, "[").replace(/\\\]/g, "]").replace(/\\\(/g, "(").replace(/\\\)/g, ")").replace(/\\\*/g, "*").replace(/\\\_/g, "_");
      ws.send(JSON.stringify({ type: "status", status: "" }));
      ws.send(JSON.stringify({ type: "start_stream" }));
      ws.send(JSON.stringify({ type: "stream_chunk", chunk: textAccumulator }));
      chatHistory.push({ role: "user", text: message, timestamp: Date.now() });
      chatHistory.push({ role: "model", text: textAccumulator, timestamp: Date.now() });
    }
  } catch (err) {
    console.error("Stream error:", err);
    let errorMsg = err.message || "Unknown error";
    if (err.message && err.message.includes("503") || err.message.includes("high demand")) {
      errorMsg = "The AI model is currently experiencing high demand. Please try again in a few moments.";
    } else if (err.status === 503) {
      errorMsg = "The AI model is currently experiencing high demand. Please try again in a few moments.";
    }
    ws.send(JSON.stringify({ type: "status", status: "" }));
    ws.send(JSON.stringify({ type: "start_stream" }));
    ws.send(JSON.stringify({ type: "stream_chunk", chunk: `\n\n<i>⚠️ ERROR processing request: ${errorMsg}</i>` }));
  }
}

async function createServer() {
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
  const server = http.createServer(app);
  
  const MAX_EMBED_TEXT_LENGTH = 30000;
  const EMBED_RATE_LIMIT_PER_MIN = 10;
  const EMBED_RATE_WINDOW_MS = 60 * 1000;
  const embedRateBuckets = new Map<string, number[]>();

  function checkEmbedRateLimit(userKey: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - EMBED_RATE_WINDOW_MS;

    // Periodic cleanup so inactive users don't accumulate in memory
    if (embedRateBuckets.size > 500) {
      for (const [k, stamps] of embedRateBuckets.entries()) {
        const recent = stamps.filter((t) => t > cutoff);
        if (recent.length === 0) embedRateBuckets.delete(k);
        else embedRateBuckets.set(k, recent);
      }
    }

    const recent = (embedRateBuckets.get(userKey) || []).filter((t) => t > cutoff);
    if (recent.length >= EMBED_RATE_LIMIT_PER_MIN) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + EMBED_RATE_WINDOW_MS - now) / 1000));
      embedRateBuckets.set(userKey, recent);
      return { allowed: false, retryAfterSec };
    }

    recent.push(now);
    embedRateBuckets.set(userKey, recent);
    return { allowed: true, retryAfterSec: 0 };
  }

  app.post("/api/embed", express.json({ limit: "128kb" }), async (req, res) => {
    try {
      const authHeader = String(req.headers.authorization || "");
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const verified = await verifyAuthToken(token);
      if (!verified || !verified.email) {
        return res.status(401).json({ error: "Authentication required" });
      }

      const emailLower = verified.email.trim().toLowerCase();
      const blocked = await isUserBlocked(emailLower);
      if (blocked) {
        return res.status(403).json({ error: "Your account is blocked from submitting events" });
      }

      const rateCheck = checkEmbedRateLimit(emailLower);
      if (!rateCheck.allowed) {
        res.setHeader("Retry-After", String(rateCheck.retryAfterSec));
        return res.status(429).json({
          error: `Rate limit exceeded (${EMBED_RATE_LIMIT_PER_MIN} requests per minute). Please retry in ${rateCheck.retryAfterSec}s.`
        });
      }

      const rawText = req.body?.text;
      if (typeof rawText !== "string") {
        return res.status(400).json({ error: "Missing text" });
      }

      const text = rawText.trim();
      if (!text) {
        return res.status(400).json({ error: "Missing text" });
      }
      if (text.length > MAX_EMBED_TEXT_LENGTH) {
        return res.status(400).json({
          error: `Text exceeds maximum allowed length of ${MAX_EMBED_TEXT_LENGTH} characters`
        });
      }

      const embeddingRes = await ai.models.embedContent({
        model: "gemini-embedding-2",
        contents: text,
        config: { outputDimensionality: 768 }
      });

      res.json({ embedding: embeddingRes.embeddings?.[0]?.values || [] });
    } catch (e) {
      console.error("Embedding error:", e);
      res.status(500).json({ error: "Failed to generate embedding" });
    }
  });

  // REST API routes for frontend UI queries

  app.get("/api/firebase_config", (req, res) => {
    res.json(firebaseConfig);
  });

  app.get("/api/presets", async (req, res) => {
    try {
        const snapshot = await adminDb.collection("presets").get();
        let presets: any[] = [];
        snapshot.forEach((docSnap) => {
            const data = docSnap.data();
            if (data && typeof data.text === "string" && data.text.trim() !== "" && typeof data.query === "string" && data.query.trim() !== "") {
                presets.push({ id: docSnap.id, ...data });
            }
        });

        // Sort presets by custom order property
        presets.sort((a, b) => {
            const orderA = typeof a.order === "number" ? a.order : 9999;
            const orderB = typeof b.order === "number" ? b.order : 9999;
            if (orderA !== orderB) return orderA - orderB;
            return (a.text || "").localeCompare(b.text || "");
        });

        res.json({ success: true, presets });
    } catch (err: any) {
        console.error("Error fetching/seeding presets:", err);
        res.status(500).json({ success: false, error: err.message });
    }
  });

  // PWA Install Tracking (anonymous counters only; zero personal data)
  const PWA_INSTALL_RATE_WINDOW_MS = 60 * 60 * 1000;
  const PWA_INSTALL_MAX_PER_HOUR = 5;
  const pwaInstallRateMap = new Map<string, number[]>();

  function allowPwaInstallPing(ipKey: string): boolean {
    const now = Date.now();
    const cutoff = now - PWA_INSTALL_RATE_WINDOW_MS;
    if (pwaInstallRateMap.size > 500) {
      for (const [k, stamps] of pwaInstallRateMap.entries()) {
        const recent = stamps.filter((t) => t > cutoff);
        if (recent.length === 0) pwaInstallRateMap.delete(k);
        else pwaInstallRateMap.set(k, recent);
      }
    }
    const recent = (pwaInstallRateMap.get(ipKey) || []).filter((t) => t > cutoff);
    if (recent.length >= PWA_INSTALL_MAX_PER_HOUR) {
      pwaInstallRateMap.set(ipKey, recent);
      return false;
    }
    recent.push(now);
    pwaInstallRateMap.set(ipKey, recent);
    return true;
  }

  app.post("/api/pwa-install", express.json({ limit: "4kb" }), async (req, res) => {
    try {
      const ipRaw = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown").split(",")[0].trim();
      if (!allowPwaInstallPing(ipRaw)) {
        return res.status(429).json({ success: false, error: "Too many install pings" });
      }

      const platformRaw = String(req.body?.platform || "other").toLowerCase().trim();
      const sourceRaw = String(req.body?.source || "standalone").toLowerCase().trim();
      const isIos = platformRaw === "ios";
      const isAndroidOrDesktop = platformRaw === "android" || platformRaw === "desktop";

      const updatePayload: Record<string, any> = {
        kind: "pwa_install_stats",
        total: FieldValue.increment(1),
        updatedAt: new Date().toISOString()
      };
      if (isIos) {
        updatePayload.iosStandalone = FieldValue.increment(1);
      } else if (isAndroidOrDesktop) {
        updatePayload.androidDesktop = FieldValue.increment(1);
        if (sourceRaw === "appinstalled") {
          updatePayload.appInstalledEvents = FieldValue.increment(1);
        }
      } else {
        updatePayload.other = FieldValue.increment(1);
      }

      await adminDb.collection("app_stats").doc("pwa_install_stats").set(updatePayload, { merge: true });
      res.json({ success: true });
    } catch (err: any) {
      console.error("Failed to record PWA install:", err);
      res.status(500).json({ success: false, error: "Failed to record install" });
    }
  });

  app.get("/api/admin/pwa-stats", async (req, res) => {
    try {
      const authHeader = String(req.headers.authorization || "");
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const verified = await verifyAuthToken(token);
      if (!verified || !verified.email) {
        return res.status(401).json({ success: false, error: "Authentication required" });
      }
      const adminOk = await isUserAdmin(verified.email.trim().toLowerCase());
      if (!adminOk) {
        return res.status(403).json({ success: false, error: "Unauthorized: Admins only" });
      }

      let snap = await adminDb.collection("app_stats").doc("pwa_install_stats").get();
      if (!snap.exists) {
        snap = await adminDb.collection("presets").doc("pwa_install_stats").get();
      }
      if (!snap.exists) {
        return res.json({
          success: true,
          stats: { total: 0, androidDesktop: 0, iosStandalone: 0, other: 0, updatedAt: null }
        });
      }
      const d = snap.data() || {};
      res.json({
        success: true,
        stats: {
          total: Number(d.total) || 0,
          androidDesktop: Number(d.androidDesktop) || 0,
          iosStandalone: Number(d.iosStandalone) || 0,
          other: Number(d.other) || 0,
          updatedAt: d.updatedAt || null
        }
      });
    } catch (err: any) {
      console.error("Failed to fetch PWA install stats:", err);
      res.status(500).json({ success: false, error: "Failed to load install stats" });
    }
  });

  app.post("/api/presets", express.json(), async (req, res) => {
    try {
        const { text, query, order, token } = req.body;
        if (!text || !query) {
            return res.status(400).json({ success: false, error: "text and query are required" });
        }

        const isAdmin = await checkIfAdmin(token);
        if (!isAdmin) {
            return res.status(403).json({ success: false, error: "Unauthorized: Admins only" });
        }

        let assignedOrder = typeof order === "number" ? order : null;
        if (assignedOrder === null) {
            const snapshot = await adminDb.collection("presets").get();
            let maxOrder = 0;
            snapshot.forEach((docSnap) => {
                const d = docSnap.data();
                if (typeof d.order === "number" && d.order > maxOrder) maxOrder = d.order;
            });
            assignedOrder = maxOrder + 1;
        }

        const docRef = await adminDb.collection("presets").add({ text, query, order: assignedOrder });
        res.json({ success: true, preset: { id: docRef.id, text, query, order: assignedOrder } });
    } catch (err: any) {
        console.error("Error adding preset:", err);
        res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post("/api/presets/reorder", express.json(), async (req, res) => {
    try {
        const { presetIds, token } = req.body;
        if (!Array.isArray(presetIds)) {
            return res.status(400).json({ success: false, error: "presetIds array is required" });
        }

        const isAdmin = await checkIfAdmin(token);
        if (!isAdmin) {
            return res.status(403).json({ success: false, error: "Unauthorized: Admins only" });
        }

        const updatePromises = presetIds.map((id: string, index: number) => {
            return adminDb.collection("presets").doc(id).update({ order: index + 1 });
        });

        await Promise.all(updatePromises);
        res.json({ success: true });
    } catch (err: any) {
        console.error("Error reordering presets:", err);
        res.status(500).json({ success: false, error: err.message });
    }
  });

  app.delete("/api/presets/:id", express.json(), async (req, res) => {
    try {
        const id = req.params.id;
        const token = req.query.token as string || req.body.token;

        const isAdmin = await checkIfAdmin(token);
        if (!isAdmin) {
            return res.status(403).json({ success: false, error: "Unauthorized: Admins only" });
        }

        await adminDb.collection("presets").doc(id).delete();
        res.json({ success: true });
    } catch (err: any) {
        console.error("Error deleting preset:", err);
        res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get("/api/chat-sessions", async (req, res) => {
    try {
        const token = req.query.token as string;

        const isAdmin = await checkIfAdmin(token);
        if (!isAdmin) {
            return res.status(403).json({ success: false, error: "Unauthorized: Admins only" });
        }

        // Active cleanup: delete any session older than 45 days
        try {
            const fortyFiveDaysAgo = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
            const expiredSnapshot = await adminDb.collection("chat_sessions").where("updatedAt", "<", fortyFiveDaysAgo).get();
            const deletePromises: Promise<any>[] = [];
            expiredSnapshot.forEach((docSnap) => {
                deletePromises.push(adminDb.collection("chat_sessions").doc(docSnap.id).delete());
            });
            if (deletePromises.length > 0) {
                await Promise.all(deletePromises);
                console.log(`Cleaned up ${deletePromises.length} expired chat sessions.`);
            }
        } catch (cleanupErr) {
            console.error("Error during active chat sessions cleanup:", cleanupErr);
        }

        const pageSize = parseInt(req.query.limit as string) || 50;
        const lastDocId = req.query.lastDocId as string;

        let qSessions = adminDb.collection("chat_sessions").orderBy("updatedAt", "desc").limit(pageSize);
        if (lastDocId) {
            const lastDocSnap = await adminDb.collection("chat_sessions").doc(lastDocId).get();
            if (lastDocSnap.exists) {
                qSessions = adminDb.collection("chat_sessions")
                    .orderBy("updatedAt", "desc")
                    .startAfter(lastDocSnap)
                    .limit(pageSize);
            }
        }

        const snapshot = await qSessions.get();
        const sessions: any[] = [];
        let nextCursor: string | null = null;
        snapshot.forEach((docSnap) => {
            sessions.push({ id: docSnap.id, ...(docSnap.data() as any) });
            nextCursor = docSnap.id;
        });
        const hasMore = sessions.length === pageSize;
        res.json({ success: true, sessions, nextCursor: hasMore ? nextCursor : null });
        
    } catch (err: any) {
        console.error("Error fetching chat sessions:", err);
        res.status(500).json({ success: false, error: err.message });
    }
  });

  // Track active WebSocket connections by sessionId
  const activeWsClients = new Map<string, Set<WebSocket>>();

  // Contact form email notification (Gmail SMTP App Password via env vars)
  const contactRateBuckets = new Map<string, number[]>();
  const CONTACT_RATE_WINDOW_MS = 10 * 60 * 1000;
  const CONTACT_RATE_MAX = 5;

  function escapeEmailHtml(raw: string): string {
    return String(raw || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function sanitizeEmailHeader(raw: string, maxLen = 180): string {
    return String(raw || "").replace(/[\r\n]+/g, " ").trim().slice(0, maxLen);
  }

  app.post("/api/contact", async (req, res) => {
    try {
      const body = req.body || {};
      // Honeypot check (bots fill hidden fields)
      if (String(body.website || "").trim()) {
        return res.json({ success: true, emailed: false });
      }

      const name = sanitizeEmailHeader(body.name, 120);
      const email = sanitizeEmailHeader(body.email, 160);
      const phone = sanitizeEmailHeader(body.phone, 40);
      const subject = sanitizeEmailHeader(body.subject, 160);
      const message = String(body.message || "").trim().slice(0, 5000);

      if (!name || !email || !subject || !message) {
        return res.status(400).json({ success: false, error: "Please fill in all required fields." });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ success: false, error: "Please provide a valid email address." });
      }

      // Simple per-IP rate limiting
      const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
      const clientIp = forwarded || req.socket.remoteAddress || "unknown";
      const now = Date.now();
      const recent = (contactRateBuckets.get(clientIp) || []).filter((ts) => now - ts < CONTACT_RATE_WINDOW_MS);
      if (recent.length >= CONTACT_RATE_MAX) {
        return res.status(429).json({ success: false, error: "Too many messages sent recently. Please try again later." });
      }
      recent.push(now);
      contactRateBuckets.set(clientIp, recent);
      if (contactRateBuckets.size > 500) {
        for (const [k, list] of contactRateBuckets.entries()) {
          const valid = list.filter((ts) => now - ts < CONTACT_RATE_WINDOW_MS);
          if (valid.length === 0) contactRateBuckets.delete(k);
          else contactRateBuckets.set(k, valid);
        }
      }

      const smtpUser = String(process.env.SMTP_USER || "").trim();
      const smtpPass = String(process.env.SMTP_PASS || "").replace(/\s+/g, "").trim();
      const notifyTo = String(process.env.CONTACT_NOTIFY_TO || smtpUser || "info.auroconnect@gmail.com").trim();

      if (!smtpUser || !smtpPass) {
        console.warn("[contact] Skipped email: SMTP_USER or SMTP_PASS is not set in this environment.");
        return res.json({ success: true, emailed: false, reason: "SMTP not configured" });
      }

      const transporter = nodemailer.createTransport({
        host: "smtp.gmail.com",
        port: 465,
        secure: true,
        auth: {
          user: smtpUser,
          pass: smtpPass
        }
      });

      const submittedAt = new Date().toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true
      });

      const htmlBody = `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
          <div style="background: #0b57d0; color: #ffffff; padding: 16px 20px;">
            <h2 style="margin: 0; font-size: 18px;">New AuroConnect Contact Message</h2>
          </div>
          <div style="padding: 20px; background: #ffffff; color: #1e293b; font-size: 14px; line-height: 1.5;">
            <table style="width: 100%; border-collapse: collapse; margin-bottom: 16px;">
              <tr><td style="padding: 6px 0; color: #64748b; width: 110px;"><strong>Name</strong></td><td style="padding: 6px 0;">${escapeEmailHtml(name)}</td></tr>
              <tr><td style="padding: 6px 0; color: #64748b;"><strong>Email</strong></td><td style="padding: 6px 0;"><a href="mailto:${escapeEmailHtml(email)}" style="color: #0b57d0;">${escapeEmailHtml(email)}</a></td></tr>
              <tr><td style="padding: 6px 0; color: #64748b;"><strong>Phone</strong></td><td style="padding: 6px 0;">${escapeEmailHtml(phone || "N/A")}</td></tr>
              <tr><td style="padding: 6px 0; color: #64748b;"><strong>Subject</strong></td><td style="padding: 6px 0;">${escapeEmailHtml(subject)}</td></tr>
              <tr><td style="padding: 6px 0; color: #64748b;"><strong>Received</strong></td><td style="padding: 6px 0;">${escapeEmailHtml(submittedAt)} IST</td></tr>
            </table>
            <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px; white-space: pre-wrap;">${escapeEmailHtml(message)}</div>
            <p style="margin: 16px 0 0; font-size: 13px; color: #64748b;">
              Reply directly to this email to respond to ${escapeEmailHtml(name)}, or view it in the
              <a href="${CANONICAL_ORIGIN}/admin" style="color: #0b57d0;">Admin Dashboard</a>.
            </p>
          </div>
        </div>
      `;

      const textBody = [
        "New AuroConnect Contact Message",
        `Name: ${name}`,
        `Email: ${email}`,
        `Phone: ${phone || "N/A"}`,
        `Subject: ${subject}`,
        `Received: ${submittedAt} IST`,
        "",
        message,
        "",
        `Admin Dashboard: ${CANONICAL_ORIGIN}/admin`
      ].join("\n");

      await transporter.sendMail({
        from: `"AuroConnect Contact Form" <${smtpUser}>`,
        to: notifyTo,
        replyTo: email,
        subject: `[AuroConnect Contact] ${subject}`,
        text: textBody,
        html: htmlBody
      });

      console.log(`[contact] Email sent to ${notifyTo} for subject="${subject}"`);
      return res.json({ success: true, emailed: true });
    } catch (err: any) {
      console.error("[contact] Error sending contact notification email:", err?.code || "", err?.message || err);
      return res.status(502).json({ success: false, error: "Could not send notification email." });
    }
  });

  // Check if a user is blocked (self or admin only)
  app.get("/api/check_blocked", async (req, res) => {
    try {
      const authHeader = String(req.headers.authorization || "");
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      if (!token) {
        return res.status(401).json({ isBlocked: false, error: "Authentication required" });
      }
      const verified = await verifyAuthToken(token);
      if (!verified || !verified.email) {
        return res.status(401).json({ isBlocked: false, error: "Invalid or expired token" });
      }
      const callerEmail = verified.email.trim().toLowerCase();
      const requestedEmail = String(req.query.email || callerEmail).trim().toLowerCase();
      if (requestedEmail !== callerEmail) {
        const adminOk = await isUserAdmin(callerEmail);
        if (!adminOk) {
          return res.status(403).json({ isBlocked: false, error: "Forbidden" });
        }
      }
      const isBlocked = await isUserBlocked(requestedEmail);
      res.json({ isBlocked });
    } catch (_err: any) {
      res.status(500).json({ isBlocked: false, error: "Failed to check status" });
    }
  });

  // Admin: Get list of blocked users
  app.get("/api/admin/blocked_users", async (req, res) => {
    try {
      const token = req.query.token as string;
      if (!token) {
        return res.status(401).json({ success: false, error: "Authentication token required" });
      }
      const verified = await verifyAuthToken(token);
      if (!verified || !verified.email) {
        return res.status(401).json({ success: false, error: "Unauthorized: Invalid or expired token" });
      }
      const callerEmail = verified.email.trim().toLowerCase();
      const isAdmin = await isUserAdmin(callerEmail);
      if (!isAdmin) {
        return res.status(403).json({ success: false, error: "Unauthorized: Admins only" });
      }

      const list = await getBlockedUsers();
      res.json({ success: true, blockedUsers: list });
    } catch (err: any) {
      console.error("Error fetching blocked users:", err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Admin: Block a user
  app.post("/api/admin/blocked_users", express.json(), async (req, res) => {
    try {
      const { token, emailToBlock, reason } = req.body;
      if (!token) {
        return res.status(401).json({ success: false, error: "Authentication token required" });
      }
      const verified = await verifyAuthToken(token);
      if (!verified || !verified.email) {
        return res.status(401).json({ success: false, error: "Unauthorized: Invalid or expired token" });
      }
      const blockingAdminEmail = verified.email.trim().toLowerCase();

      const isAdmin = await isUserAdmin(blockingAdminEmail);
      if (!isAdmin) {
        return res.status(403).json({ success: false, error: "Unauthorized: Only administrators can block users" });
      }

      if (!emailToBlock || typeof emailToBlock !== "string") {
        return res.status(400).json({ success: false, error: "Valid email address required" });
      }

      const cleanEmail = emailToBlock.trim().toLowerCase();
      if (cleanEmail === blockingAdminEmail) {
        return res.status(400).json({ success: false, error: "You cannot block your own admin account" });
      }

      const entry = await blockUser(cleanEmail, blockingAdminEmail, reason || "Blocked by administrator");

      res.json({ success: true, message: `Successfully blocked ${cleanEmail}`, blockedUser: entry });
    } catch (err: any) {
      console.error("Error blocking user:", err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Admin: Unblock a user
  app.delete("/api/admin/blocked_users/:email", express.json(), async (req, res) => {
    try {
      let token = (req.query.token as string) || (req.body && req.body.token) || "";
      if (!token && req.headers.authorization) {
        token = req.headers.authorization.replace(/^Bearer\s+/i, "");
      }
      
      if (!token) {
        return res.status(401).json({ success: false, error: "Authentication token required" });
      }

      const verified = await verifyAuthToken(token);
      if (!verified || !verified.email) {
        return res.status(401).json({ success: false, error: "Unauthorized: Invalid or expired token" });
      }

      const unblockingAdminEmail = verified.email.trim().toLowerCase();
      const isAdmin = await isUserAdmin(unblockingAdminEmail);
      if (!isAdmin) {
        return res.status(403).json({ success: false, error: "Unauthorized: Only administrators can unblock users" });
      }

      const rawParam = req.params.email || "";
      const emailToUnblock = decodeURIComponent(rawParam).trim().toLowerCase();
      if (!emailToUnblock) {
        return res.status(400).json({ success: false, error: "Email parameter required" });
      }

      console.log(`[Unblock Admin API] Unblocking ${emailToUnblock} requested by ${unblockingAdminEmail}`);
      await unblockUser(emailToUnblock);

      res.json({ success: true, message: `Successfully unblocked ${emailToUnblock}` });
    } catch (err: any) {
      console.error("Error unblocking user:", err);
      res.status(500).json({ success: false, error: err.message || "Failed to unblock user" });
    }
  });

  app.post("/api/admin/push-support-notification", async (req, res) => {
    try {
      const { token, sessionId, customMessage, broadcast } = req.body;

      const isAdmin = await checkIfAdmin(token);
      if (!isAdmin) {
        return res.status(403).json({ success: false, error: "Unauthorized: Admins only" });
      }

      const supportText = customMessage || 
        "☕ **Buy Me a Coffee**\n\n" +
        "If AuroConnect has been helpful in discovering activities, exploring events, or finding your way around Auroville, and you feel like supporting this little project, you’re welcome to buy us a coffee.\n\n" +
        "Every contribution, big or small, is genuinely appreciated and helps us keep AuroConnect going.\n\n" +
        "Thank you for being here and being part of the journey. 💛\n\n" +
        "[👉 **Support AuroConnect with a Coffee**](https://rzp.io/rzp/AuroConnect)";

      let deliveredCount = 0;
      let sessionsUpdated = 0;

      if (broadcast || sessionId === "ALL") {
        // Send real-time notification to all connected WebSockets
        for (const [sessId, sockets] of activeWsClients.entries()) {
          for (const socket of sockets) {
            if (socket.readyState === 1) { // OPEN
              socket.send(JSON.stringify({
                type: "support_notification",
                content: supportText,
                link: "https://rzp.io/rzp/AuroConnect"
              }));
              deliveredCount++;
            }
          }
        }

        // Persist to recent active chat sessions in Firestore via Admin SDK
        const snapshot = await adminDb.collection("chat_sessions").orderBy("updatedAt", "desc").limit(50).get();

        const updatePromises: Promise<any>[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          const msgs = Array.isArray(data.messages) ? [...data.messages] : [];
          msgs.push({
            role: "model",
            text: supportText,
            timestamp: Date.now(),
            isSupportPrompt: true
          });
          const sessionRef = adminDb.collection("chat_sessions").doc(docSnap.id);
          updatePromises.push(
            sessionRef.set({ messages: msgs, lastSupportPushedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, { merge: true })
          );
        });

        await Promise.all(updatePromises);
        sessionsUpdated = updatePromises.length;

      } else if (sessionId) {
        // Send real-time WS notification if client is online
        const sockets = activeWsClients.get(sessionId);
        if (sockets) {
          for (const socket of sockets) {
            if (socket.readyState === 1) { // OPEN
              socket.send(JSON.stringify({
                type: "support_notification",
                content: supportText,
                link: "https://rzp.io/rzp/AuroConnect"
              }));
              deliveredCount++;
            }
          }
        }

        // Persist message to Firestore chat_sessions document via Admin SDK
        const sessionRef = adminDb.collection("chat_sessions").doc(sessionId);
        const docSnap = await sessionRef.get();
        let msgs: any[] = [];
        const existingDocData = docSnap.exists ? docSnap.data() : {};
        if (docSnap.exists && Array.isArray(existingDocData?.messages)) {
          msgs = [...existingDocData.messages];
        }
        const pushTimeIso = new Date().toISOString();
        msgs.push({
          role: "model",
          text: supportText,
          timestamp: Date.now(),
          isSupportPrompt: true
        });

        const existingHistory = Array.isArray(existingDocData?.supportPushedHistory) ? [...existingDocData.supportPushedHistory] : [];
        existingHistory.push(pushTimeIso);

        await sessionRef.set({
          messages: msgs,
          lastSupportPushedAt: pushTimeIso,
          supportPushedHistory: existingHistory,
          updatedAt: pushTimeIso
        }, { merge: true });
        sessionsUpdated = 1;
      } else {
        return res.status(400).json({ success: false, error: "Missing sessionId or broadcast flag" });
      }

      res.json({
        success: true,
        deliveredOnlineCount: deliveredCount,
        sessionsUpdatedCount: sessionsUpdated
      });
    } catch (err: any) {
      console.error("Error pushing support notification:", err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Load Savitri lines directly from Firestore database using REST API
  let savitriLines: any[] = [];
  let savitriLoadPromise: Promise<void> | null = null;

  const loadSavitriLinesFromFirestore = async (): Promise<void> => {
    if (savitriLines.length > 0) return;
    if (savitriLoadPromise) return savitriLoadPromise;

    savitriLoadPromise = (async () => {
      try {
        console.log("Loading Savitri lines dataset directly from Firestore database using REST API...");
        const metaRes = await fetch("https://firestore.googleapis.com/v1/projects/auro-connect/databases/(default)/documents/presets/savitri_meta");
        if (!metaRes.ok) {
          throw new Error(`Failed to fetch Savitri meta: ${metaRes.statusText}`);
        }
        const metaData: any = await metaRes.json();
        let totalChunks = 0;
        if (metaData?.fields?.totalChunks?.integerValue) {
          totalChunks = parseInt(metaData.fields.totalChunks.integerValue, 10);
        }

        const allLines: any[] = [];
        const fetchChunk = async (i: number) => {
          try {
            const chunkRes = await fetch(`https://firestore.googleapis.com/v1/projects/auro-connect/databases/(default)/documents/presets/savitri_chunk_${i}`);
            if (!chunkRes.ok) {
              console.warn(`Savitri chunk ${i} warning: ${chunkRes.statusText}`);
              return [];
            }
            const chunkData: any = await chunkRes.json();
            const rawLines = chunkData?.fields?.lines?.arrayValue?.values || [];
            return rawLines.map((val: any) => {
              const fields = val?.mapValue?.fields || {};
              return {
                bookTitle: fields.bookTitle?.stringValue || "",
                text: fields.text?.stringValue || "",
                book: fields.book?.stringValue || "",
                canto: fields.canto?.stringValue || "",
                cantoTitle: fields.cantoTitle?.stringValue || "",
                lineIndex: fields.lineIndex?.integerValue ? parseInt(fields.lineIndex.integerValue, 10) : 0
              };
            });
          } catch (chunkErr: any) {
            console.warn(`Savitri chunk ${i} fetch error:`, chunkErr.message);
            return [];
          }
        };

        const batchSize = 10;
        for (let i = 0; i < totalChunks; i += batchSize) {
          const batchPromises = [];
          for (let j = 0; j < batchSize && (i + j) < totalChunks; j++) {
            batchPromises.push(fetchChunk(i + j));
          }
          const results = await Promise.all(batchPromises);
          for (const res of results) {
            if (Array.isArray(res)) allLines.push(...res);
          }
        }

        if (allLines.length > 0) {
          savitriLines = allLines;
          console.log(`Successfully loaded ${savitriLines.length} Savitri lines directly from Firestore database.`);
        }
      } catch (e: any) {
        console.error("Error loading Savitri lines from Firestore (REST API):", e.message || e);
      } finally {
        savitriLoadPromise = null;
      }
    })();

    return savitriLoadPromise;
  };
  loadSavitriLinesFromFirestore();

  app.get("/api/savitri-quote", async (req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    try {
        if (savitriLines.length === 0) {
            await loadSavitriLinesFromFirestore();
        }
        if (savitriLines.length === 0) {
            return res.json({
                success: true,
                lines: [
                    "IT WAS the hour before the Gods awake.",
                    "Across the path of the divine Event",
                    "The huge foreboding mind of Night, alone",
                    "In her unlit temple of eternity,"
                ],
                book: "BOOK ONE",
                bookTitle: "The Book of Beginnings",
                canto: "Canto One",
                cantoTitle: "The Symbol Dawn"
            });
        }

        let attempts = 0;
        while (attempts < 100) {
            const idx = Math.floor(Math.random() * (savitriLines.length - 4));
            const first = savitriLines[idx];
            const second = savitriLines[idx + 1];
            const third = savitriLines[idx + 2];
            const fourth = savitriLines[idx + 3];

            // Ensure they are consecutive, belong to same Canto/Book, AND are non-duplicate lines
            if (first && second && third && fourth &&
                first.canto === fourth.canto && 
                first.book === fourth.book &&
                first.text !== second.text && 
                second.text !== third.text && 
                third.text !== fourth.text) {
                return res.json({
                    success: true,
                    lines: [first.text, second.text, third.text, fourth.text],
                    book: first.book,
                    bookTitle: first.bookTitle,
                    canto: first.canto,
                    cantoTitle: first.cantoTitle
                });
            }
            attempts++;
        }

        // Fallback to distinct 4 stanza lines
        return res.json({
            success: true,
            lines: [
                "IT WAS the hour before the Gods awake.",
                "Across the path of the divine Event",
                "The huge foreboding mind of Night, alone",
                "In her unlit temple of eternity,"
            ],
            book: "BOOK ONE",
            bookTitle: "The Book of Beginnings",
            canto: "Canto One",
            cantoTitle: "The Symbol Dawn"
        });
    } catch (err: any) {
        res.status(500).json({ success: false, error: err.message });
    }
  });

  function sanitizePublicEvent(raw: any): Record<string, any> {
    if (!raw || typeof raw !== "object") return {};
    const oh = raw.originalHeaders && typeof raw.originalHeaders === "object" ? raw.originalHeaders : null;
    const fallbackDescription =
      raw.description ||
      (oh
        ? oh.description ||
          oh.details ||
          oh.about ||
          oh["event description"] ||
          oh["description / details"] ||
          ""
        : "");
    const clean: Record<string, any> = { ...raw };
    if (!clean.description && fallbackDescription) clean.description = fallbackDescription;
    if (!clean.startDate && oh?.startDate) clean.startDate = oh.startDate;
    if (!clean.endDate && oh?.endDate) clean.endDate = oh.endDate;
    if (!clean.startTime && oh?.startTime) clean.startTime = oh.startTime;
    if (!clean.endTime && oh?.endTime) clean.endTime = oh.endTime;
    if (!clean.days && oh?.days) clean.days = oh.days;
    if (!clean.times && oh?.times) clean.times = oh.times;

    delete clean.embeddingVector;
    delete clean.submittedBy;
    delete clean.originalHeaders;
    return clean;
  }

  app.get("/api/events", async (req, res) => {
    try {
        const query = (req.query.query || "") as string;
        const day = (req.query.day || "") as string;
        const category = (req.query.category || "") as string;
        
        let rawEvents = await searchAurovilleEvents(query, query ? "specific" : "broad", day || undefined, undefined, undefined, undefined, undefined, true, undefined);
        
        let eventsList = Array.isArray(rawEvents) ? rawEvents : [];
        if (category && category.toLowerCase() !== "all") {
            eventsList = eventsList.filter((ev: any) => 
                String(ev.category || "").toLowerCase() === category.toLowerCase()
            );
        }
        
        // Format times for client display and strip private/internal fields
        const displayEvents = eventsList.map((ev: any) => {
            return sanitizePublicEvent({
                ...ev,
                times: formatDisplayTimes(ev.times || "")
            });
        });
        
        res.json({ success: true, events: displayEvents });
    } catch (err: any) {
        console.error("Failed to get events:", err);
        res.status(500).json({ success: false, error: "Failed to load events" });
    }
  });

  let strippedEventsCache: any[] | null = null;
  let strippedEventsCacheTime = 0;
  let strippedEventsInFlight: Promise<any[]> | null = null;
  const STRIPPED_EVENTS_TTL_MS = 60000;

  type CachedNoticeProfile = {
    displayName: string;
    avatarUrl: string;
    phone: string;
    showEmail: boolean;
    showPhone: boolean;
  };
  let cachedNoticeProfiles: Map<string, CachedNoticeProfile> | null = null;
  let cachedNoticeProfilesTime = 0;
  let cachedNoticeProfilesInFlight: Promise<Map<string, CachedNoticeProfile>> | null = null;

  async function getCachedNoticeProfiles(forceFresh = false): Promise<Map<string, CachedNoticeProfile>> {
    const now = Date.now();
    if (!forceFresh && cachedNoticeProfiles && (now - cachedNoticeProfilesTime) < STRIPPED_EVENTS_TTL_MS) {
      return cachedNoticeProfiles;
    }
    if (!forceFresh && cachedNoticeProfilesInFlight) {
      return cachedNoticeProfilesInFlight;
    }
    cachedNoticeProfilesInFlight = (async () => {
      try {
        const profileByEmail = new Map<string, CachedNoticeProfile>();
        const profilesSnap = await adminDb.collection("user_profiles").get();
        profilesSnap.forEach((docSnap) => {
          const d = docSnap.data() as any;
          if (d && d.email) {
            profileByEmail.set(String(d.email).trim().toLowerCase(), {
              displayName: String(d.displayName || "").trim(),
              avatarUrl: String(d.avatarUrl || "").trim(),
              phone: String(d.phone || "").trim(),
              showEmail: d.showEmail === true,
              showPhone: d.showPhone === true
            });
          }
        });
        cachedNoticeProfiles = profileByEmail;
        cachedNoticeProfilesTime = Date.now();
        return profileByEmail;
      } catch (err: any) {
        console.error("Failed to load user_profiles for Notice Board (falling back to event names):", err?.message || err);
        return cachedNoticeProfiles || new Map();
      } finally {
        cachedNoticeProfilesInFlight = null;
      }
    })();
    return cachedNoticeProfilesInFlight;
  }

  let cachedAdminEmails: Set<string> | null = null;
  let cachedAdminEmailsTime = 0;
  let cachedAdminEmailsInFlight: Promise<Set<string>> | null = null;

  async function getCachedAdminEmails(forceFresh = false): Promise<Set<string>> {
    const now = Date.now();
    if (!forceFresh && cachedAdminEmails && (now - cachedAdminEmailsTime) < STRIPPED_EVENTS_TTL_MS) {
      return cachedAdminEmails;
    }
    if (!forceFresh && cachedAdminEmailsInFlight) {
      return cachedAdminEmailsInFlight;
    }
    cachedAdminEmailsInFlight = (async () => {
      const adminsSet = new Set<string>([
        "info.experientialholidays@gmail.com",
        "info.auroconnect@gmail.com"
      ]);
      try {
        const adminsSnap = await adminDb.collection("admins").get();
        adminsSnap.forEach((docSnap) => {
          const idEmail = String(docSnap.id || "").trim().toLowerCase();
          if (idEmail) adminsSet.add(idEmail);
          const d = docSnap.data() as any;
          if (d && d.email) {
            adminsSet.add(String(d.email).trim().toLowerCase());
          }
        });
        cachedAdminEmails = adminsSet;
        cachedAdminEmailsTime = Date.now();
        return adminsSet;
      } catch (err: any) {
        console.error("Failed to load admins collection for Notice Board:", err?.message || err);
        return cachedAdminEmails || adminsSet;
      } finally {
        cachedAdminEmailsInFlight = null;
      }
    })();
    return cachedAdminEmailsInFlight;
  }

  function stripEventForDashboard(id: string, data: any) {
    const hasEmbedding = Boolean(
      data &&
      data.embeddingVector &&
      (
        (Array.isArray(data.embeddingVector) && data.embeddingVector.length > 0) ||
        (typeof data.embeddingVector.length === "number" && data.embeddingVector.length > 0) ||
        (typeof data.embeddingVector.toArray === "function" && data.embeddingVector.toArray().length > 0)
      )
    );
    const { embeddingVector: _omittedVector, ...rest } = data || {};
    return {
      id,
      ...rest,
      hasEmbedding
    };
  }

  async function getStrippedAllEvents(forceFresh = false): Promise<any[]> {
    const now = Date.now();
    if (!forceFresh && strippedEventsCache && (now - strippedEventsCacheTime) < STRIPPED_EVENTS_TTL_MS) {
      return strippedEventsCache;
    }
    if (!forceFresh && strippedEventsInFlight) {
      return strippedEventsInFlight;
    }
    strippedEventsInFlight = (async () => {
      try {
        const snapshot = await getDocs(collection(db, "events"));
        const list: any[] = [];
        snapshot.forEach((docSnap) => {
          list.push(stripEventForDashboard(docSnap.id, docSnap.data()));
        });
        list.sort((a, b) => {
          const dateA = Math.max(a.updatedAt ? new Date(a.updatedAt).getTime() : 0, a.submittedAt ? new Date(a.submittedAt).getTime() : 0);
          const dateB = Math.max(b.updatedAt ? new Date(b.updatedAt).getTime() : 0, b.submittedAt ? new Date(b.submittedAt).getTime() : 0);
          return dateB - dateA;
        });
        strippedEventsCache = list;
        strippedEventsCacheTime = Date.now();
        return list;
      } finally {
        strippedEventsInFlight = null;
      }
    })();
    return strippedEventsInFlight;
  }

  function formatDateToYYYYMMDDServer(dateStr: any): string {
    if (!dateStr) return "";
    const raw = String(dateStr).trim();
    if (!raw) return "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    const d = new Date(raw);
    if (!isNaN(d.getTime())) {
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }
    const parts = raw.split(/[-/]/);
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        return `${parts[0]}-${parts[1].padStart(2, "0")}-${parts[2].padStart(2, "0")}`;
      }
      if (parts[2].length === 4) {
        let day = parseInt(parts[0], 10);
        let month = parseInt(parts[1], 10);
        const year = parts[2];
        if (month > 12 && day <= 12) { const t = day; day = month; month = t; }
        if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
          return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        }
      }
    }
    return "";
  }

  function getEventStartDateServer(e: any): string {
    if (e.startDate) return formatDateToYYYYMMDDServer(e.startDate);
    if (e.originalHeaders && e.originalHeaders.startDate) return formatDateToYYYYMMDDServer(e.originalHeaders.startDate);
    if (e.dates) {
      const parts = String(e.dates).split(" to ");
      if (parts[0]) return formatDateToYYYYMMDDServer(parts[0]);
    }
    return "";
  }

  function getEventEndDateServer(e: any): string {
    if (e.endDate) return formatDateToYYYYMMDDServer(e.endDate);
    if (e.originalHeaders && e.originalHeaders.endDate) return formatDateToYYYYMMDDServer(e.originalHeaders.endDate);
    if (e.dates) {
      const parts = String(e.dates).split(" to ");
      if (parts[1]) return formatDateToYYYYMMDDServer(parts[1]);
      if (parts[0]) return formatDateToYYYYMMDDServer(parts[0]);
    }
    return "";
  }

  function isEventPastServer(ev: any, todayStr: string): boolean {
    const end = getEventEndDateServer(ev);
    if (!end) {
      const start = getEventStartDateServer(ev);
      if (start) {
        const category = String(ev.category || "").toLowerCase().trim();
        const scheduleType = String(ev.scheduleType || "").toLowerCase().trim();
        const days = String(ev.days || "").toLowerCase().trim();
        const isDaily = days.includes("daily") || days.includes("every day") || days.includes("everyday") || category.includes("daily");
        const isWeekly = category.includes("weekly") || scheduleType === "weekly" || scheduleType === "recurring" || Boolean(ev.days);
        if (!isDaily && !isWeekly) return start < todayStr;
      }
      return false;
    }
    return end < todayStr;
  }

  function isEventMatchQueryServer(e: any, qStr: string): boolean {
    if (!qStr) return true;
    const q = qStr.toLowerCase().trim();
    const fields = [
      "title", "description", "venue", "category", "type", "audience",
      "contactPerson", "contact", "whatsapp", "email", "excelFilename",
      "submittedBy", "cost", "days", "times"
    ];
    for (const f of fields) {
      if (e[f] && String(e[f]).toLowerCase().includes(q)) return true;
    }
    if (e.originalHeaders && typeof e.originalHeaders === "object") {
      for (const key of Object.keys(e.originalHeaders)) {
        if (key.toLowerCase().includes(q)) return true;
        const val = e.originalHeaders[key];
        if (val) {
          if (typeof val === "object") {
            if (JSON.stringify(val).toLowerCase().includes(q)) return true;
          } else if (String(val).toLowerCase().includes(q)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  function filterAndPaginateEvents(sourceEvents: any[], queryObj: any) {
    let working = [...sourceEvents];
    if (String(queryObj.sortBy || "") === "repost") {
      working.sort((a, b) => {
        const tA = new Date(a.lastRepostedAt || a.noticeBoardAt || a.updatedAt || a.submittedAt || 0).getTime() || 0;
        const tB = new Date(b.lastRepostedAt || b.noticeBoardAt || b.updatedAt || b.submittedAt || 0).getTime() || 0;
        return tB - tA;
      });
    }

    let meta: { excelFiles: string[]; types: string[]; dates: string[] } | undefined;
    if (queryObj.includeMeta === "1" || queryObj.includeMeta === "true") {
      const excelSet = new Set<string>();
      const typeSet = new Set<string>();
      const dateSet = new Set<string>();
      for (const e of working) {
        if (e.excelFilename) excelSet.add(String(e.excelFilename));
        if (e.type) typeSet.add(String(e.type));
        if (e.dates) dateSet.add(String(e.dates));
      }
      meta = {
        excelFiles: Array.from(excelSet).filter((v) => v.trim() !== "").sort(),
        types: Array.from(typeSet).filter((v) => v.trim() !== "").sort(),
        dates: Array.from(dateSet).filter((v) => v.trim() !== "").sort()
      };
    }

    const categoryFilter = String(queryObj.category || "").trim();
    const excelFilter = String(queryObj.excel || "").trim();
    const typeFilter = String(queryObj.type || "").trim();
    const startDateFilter = String(queryObj.startDate || "").trim();
    const endDateFilter = String(queryObj.endDate || "").trim();
    const datesFilter = String(queryObj.dates || "").trim();
    const searchQuery = String(queryObj.q || "").trim().toLowerCase();
    const subTab = String(queryObj.subTab || "").trim().toLowerCase();

    if (categoryFilter) working = working.filter((e) => e.category === categoryFilter);
    if (excelFilter) {
      working = excelFilter === "form"
        ? working.filter((e) => !e.excelFilename)
        : working.filter((e) => e.excelFilename === excelFilter);
    }
    if (typeFilter) working = working.filter((e) => e.type === typeFilter);
    if (startDateFilter || endDateFilter) {
      working = working.filter((e) => {
        const eventStart = getEventStartDateServer(e);
        const eventEnd = getEventEndDateServer(e);
        if (!eventStart) return false;
        if (startDateFilter && endDateFilter) return (eventStart <= endDateFilter && (eventEnd || eventStart) >= startDateFilter);
        if (startDateFilter) return ((eventEnd || eventStart) >= startDateFilter);
        if (endDateFilter) return (eventStart <= endDateFilter);
        return true;
      });
    }
    if (datesFilter) working = working.filter((e) => String(e.dates || "") === datesFilter);
    if (searchQuery) working = working.filter((e) => isEventMatchQueryServer(e, searchQuery));
    if (subTab === "current" || subTab === "past") {
      const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
      working = working.filter((e) => subTab === "current" ? !isEventPastServer(e, todayStr) : isEventPastServer(e, todayStr));
    }

    const totalMatching = working.length;
    const offset = Math.max(0, parseInt(String(queryObj.offset || "0"), 10) || 0);
    const limitVal = Math.min(200, Math.max(1, parseInt(String(queryObj.limit || "50"), 10) || 50));
    const pageEvents = working.slice(offset, offset + limitVal);

    return {
      events: pageEvents,
      totalMatching,
      totalAll: sourceEvents.length,
      offset,
      limit: limitVal,
      hasMore: offset + pageEvents.length < totalMatching,
      nextOffset: offset + pageEvents.length,
      ...(meta ? { meta } : {})
    };
  }

  app.post("/api/events/invalidate-cache", async (req, res) => {
    try {
      const authHeader = String(req.headers.authorization || "");
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const verified = await verifyAuthToken(token);
      if (!verified || !verified.email) {
        return res.status(401).json({ success: false, error: "Authentication required" });
      }
      strippedEventsCache = null;
      strippedEventsCacheTime = 0;
      cachedNoticeProfiles = null;
      cachedNoticeProfilesTime = 0;
      cachedAdminEmails = null;
      cachedAdminEmailsTime = 0;
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get("/api/my-events", async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      const authHeader = String(req.headers.authorization || "");
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const verified = await verifyAuthToken(token);
      if (!verified || !verified.email) {
        return res.status(401).json({ success: false, error: "Authentication required" });
      }
      const callerEmailLower = verified.email.trim().toLowerCase();
      const forceFresh = req.query.fresh === "1" || req.query.fresh === "true";

      const allEvents = await getStrippedAllEvents(forceFresh);
      const userEvents = allEvents.filter(
        (ev) => String(ev.submittedBy || "").trim().toLowerCase() === callerEmailLower
      );

      if (req.query.paginated === "1" || req.query.limit !== undefined || req.query.offset !== undefined) {
        return res.json({
          success: true,
          ...filterAndPaginateEvents(userEvents, req.query)
        });
      }

      res.json({ success: true, events: userEvents });
    } catch (err: any) {
      console.error("Failed to fetch /api/my-events:", err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get("/api/admin/events", async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      const authHeader = String(req.headers.authorization || "");
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const verified = await verifyAuthToken(token);
      if (!verified || !verified.email) {
        return res.status(401).json({ success: false, error: "Authentication required" });
      }
      const isAdmin = await isUserAdmin(verified.email.trim().toLowerCase());
      if (!isAdmin) {
        return res.status(403).json({ success: false, error: "Unauthorized: Admins only" });
      }
      const forceFresh = req.query.fresh === "1" || req.query.fresh === "true";
      const events = await getStrippedAllEvents(forceFresh);

      if (req.query.paginated === "1" || req.query.limit !== undefined || req.query.offset !== undefined) {
        return res.json({
          success: true,
          ...filterAndPaginateEvents(events, req.query)
        });
      }

      res.json({ success: true, events });
    } catch (err: any) {
      console.error("Failed to fetch /api/admin/events:", err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get("/api/admin/media-proxy", async (req, res) => {
    try {
      const authHeader = String(req.headers.authorization || "");
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const verified = await verifyAuthToken(token);
      if (!verified || !verified.email) {
        return res.status(401).send("Authentication required");
      }
      const adminOk = await isUserAdmin(verified.email.trim().toLowerCase());
      if (!adminOk) {
        return res.status(403).send("Unauthorized: Admins only");
      }

      const targetUrl = String(req.query.url || "").trim();
      if (!targetUrl) {
        return res.status(400).send("Missing url parameter");
      }

      const isAllowedMediaHost = (raw: string): URL | null => {
        try {
          const parsed = new URL(raw);
          if (parsed.protocol !== "https:") return null;
          const h = parsed.hostname.toLowerCase();
          const ok =
            h === "firebasestorage.googleapis.com" ||
            h === "storage.googleapis.com" ||
            h.endsWith(".firebasestorage.app");
          return ok ? parsed : null;
        } catch {
          return null;
        }
      };

      let currentUrl = isAllowedMediaHost(targetUrl);
      if (!currentUrl) {
        return res.status(403).send("Only HTTPS Firebase Storage URLs are permitted");
      }

      let upstream: Response | null = null;
      for (let hops = 0; hops <= 3; hops++) {
        upstream = await fetch(currentUrl.toString(), {
          redirect: "manual",
          signal: AbortSignal.timeout(15000)
        });
        if (upstream.status >= 300 && upstream.status < 400) {
          const loc = upstream.headers.get("location");
          if (!loc || hops === 3) {
            return res.status(502).send("Too many or invalid redirects");
          }
          const nextUrl = isAllowedMediaHost(new URL(loc, currentUrl).toString());
          if (!nextUrl) {
            return res.status(403).send("Redirect target host is not permitted");
          }
          currentUrl = nextUrl;
          continue;
        }
        break;
      }
      if (!upstream || !upstream.ok) {
        return res.status(upstream ? upstream.status : 502).send(`Upstream HTTP ${upstream ? upstream.status : "error"}`);
      }

      const contentType = upstream.headers.get("content-type") || "application/octet-stream";
      if (!contentType.toLowerCase().startsWith("image/") && contentType.toLowerCase() !== "application/octet-stream" && contentType.toLowerCase() !== "application/pdf") {
        return res.status(415).send(`Unsupported content type: ${contentType}`);
      }

      const MEDIA_PROXY_MAX_BYTES = 26 * 1024 * 1024;
      const declaredLen = parseInt(upstream.headers.get("content-length") || "0", 10);
      if (Number.isFinite(declaredLen) && declaredLen > MEDIA_PROXY_MAX_BYTES) {
        return res.status(413).send("File exceeds 25 MB limit");
      }

      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      if (upstream.body) {
        const reader = upstream.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            totalBytes += value.byteLength;
            if (totalBytes > MEDIA_PROXY_MAX_BYTES) {
              await reader.cancel().catch(() => {});
              return res.status(413).send("File exceeds 25 MB limit");
            }
            chunks.push(value);
          }
        }
      } else {
        const ab = await upstream.arrayBuffer();
        if (ab.byteLength > MEDIA_PROXY_MAX_BYTES) {
          return res.status(413).send("File exceeds 25 MB limit");
        }
        chunks.push(new Uint8Array(ab));
        totalBytes = ab.byteLength;
      }

      const buffer = Buffer.concat(chunks, totalBytes);
      res.setHeader("Content-Type", contentType);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Original-Size", String(totalBytes));
      res.setHeader("Cache-Control", "no-store");
      res.send(buffer);
    } catch (err: any) {
      console.error("Admin media proxy error:", err);
      res.status(500).send("Proxy error");
    }
  });

  const deriveNoticeAccountName = (explicitName: string, emailStr: string): string => {
    const cleanExplicit = String(explicitName || "").trim();
    if (cleanExplicit) return cleanExplicit;
    const cleanEmail = String(emailStr || "").trim();
    if (cleanEmail && cleanEmail.includes("@")) {
      const localPart = cleanEmail.split("@")[0].replace(/[._-]+/g, " ").trim();
      if (localPart) {
        return localPart.replace(/\b\w/g, (c) => c.toUpperCase());
      }
    }
    return "Community Member";
  };

  const attachSubmitterProfileToEvent = (
    publicEv: Record<string, any>,
    rawEv: any,
    profileByEmail: Map<string, CachedNoticeProfile>
  ) => {
    const submittedByRaw = String(rawEv?.submittedBy || "").trim();
    const submittedByLower = submittedByRaw.toLowerCase();
    const profile = submittedByLower ? profileByEmail.get(submittedByLower) : undefined;
    const explicitName = String(rawEv?.submitterName || rawEv?.submittedByName || "").trim();
    publicEv.submitterName = (profile && profile.displayName)
      ? profile.displayName
      : (explicitName || deriveNoticeAccountName("", submittedByRaw));
    publicEv.submitterAvatarUrl = (profile && profile.avatarUrl) ? profile.avatarUrl : "";
    publicEv.submitterEmail = (profile && profile.showEmail === true) ? submittedByLower : "";
    publicEv.submitterPhone = (profile && profile.showPhone === true && profile.phone) ? profile.phone : "";
    return publicEv;
  };

  app.get("/api/events/:id", async (req, res) => {
    try {
        const id = req.params.id;
        const docSnap = await getDoc(doc(db, "events", id));
        
        if (docSnap.exists()) {
            const evData = docSnap.data();
            if (evData.hidden === true || evData.hidden === "true") {
                return res.status(404).json({ success: false, error: "Event not found" });
            }
            const profileByEmail = await getCachedNoticeProfiles();
            const eventObj = sanitizePublicEvent({ uuid: docSnap.id, ...evData, times: formatDisplayTimes(evData.times || "") });
            attachSubmitterProfileToEvent(eventObj, evData, profileByEmail);

            const authHeader = String(req.headers.authorization || "");
            if (authHeader.startsWith("Bearer ")) {
              const token = authHeader.slice(7).trim();
              if (token) {
                const verified = await verifyAuthToken(token);
                if (verified && verified.email) {
                  const viewerEmail = verified.email.toLowerCase();
                  const viewerIsAdmin = await isUserAdmin(viewerEmail);
                  const submittedByLower = String(evData.submittedBy || "").trim().toLowerCase();
                  eventObj.canDelete = Boolean(viewerIsAdmin || (submittedByLower && submittedByLower === viewerEmail));
                }
              }
            }

            res.json({
                success: true,
                event: eventObj
            });
        } else {
            res.status(404).json({ success: false, error: "Event not found" });
        }
    } catch (err: any) {
        console.error("Failed to get event:", err);
        res.status(500).json({ success: false, error: "Failed to load event" });
    }
  });

  app.get("/api/user-profile", async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      const authHeader = String(req.headers.authorization || "");
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const verified = await verifyAuthToken(token);
      if (!verified || !verified.email) {
        return res.status(401).json({ success: false, error: "Authentication required" });
      }

      const emailLower = verified.email.toLowerCase();
      const accountNameParam = String(req.query.accountName || "").trim();
      const realAccountName = accountNameParam || String(verified.name || "").trim();
      const defaultAccountName = deriveNoticeAccountName(realAccountName, emailLower);

      const profileRef = adminDb.collection("user_profiles").doc(emailLower);
      const snap = await profileRef.get();
      const nowIso = new Date().toISOString();

      if (!snap.exists) {
        const initialProfile = {
          kind: "user_profile",
          email: emailLower,
          displayName: defaultAccountName,
          defaultAccountName,
          avatarUrl: "",
          phone: "",
          showEmail: false,
          showPhone: false,
          nameHistory: [
            {
              name: defaultAccountName,
              changedAt: nowIso,
              source: realAccountName ? "Account Default" : "Email Default"
            }
          ],
          createdAt: nowIso,
          updatedAt: nowIso
        };
        await profileRef.set(initialProfile);
        return res.json({ success: true, profile: initialProfile });
      }

      const data = snap.data() as any;
      const nameHistory = Array.isArray(data.nameHistory) ? data.nameHistory : [];
      let displayName = String(data.displayName || "").trim() || defaultAccountName;
      let storedDefault = String(data.defaultAccountName || "").trim() || defaultAccountName;

      // If account name wasn't captured on initial creation and user hasn't customized name yet, sync account name cleanly
      if (realAccountName && storedDefault !== realAccountName && nameHistory.length <= 1 && displayName === storedDefault) {
        storedDefault = realAccountName;
        displayName = realAccountName;
        const upgraded = {
          ...data,
          displayName,
          defaultAccountName: storedDefault,
          phone: String(data.phone || "").trim(),
          showEmail: data.showEmail === true,
          showPhone: data.showPhone === true,
          nameHistory: [
            ...nameHistory,
            { name: realAccountName, changedAt: nowIso, source: "Account Default Synced" }
          ],
          updatedAt: nowIso
        };
        await profileRef.set(upgraded);
        return res.json({ success: true, profile: upgraded });
      }

      return res.json({
        success: true,
        profile: {
          kind: "user_profile",
          email: emailLower,
          displayName,
          defaultAccountName: storedDefault,
          avatarUrl: String(data.avatarUrl || "").trim(),
          phone: String(data.phone || "").trim(),
          showEmail: data.showEmail === true,
          showPhone: data.showPhone === true,
          nameHistory,
          createdAt: data.createdAt || nowIso,
          updatedAt: data.updatedAt || nowIso
        }
      });
    } catch (err: any) {
      console.error("Failed to fetch user profile:", err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post("/api/user-profile", express.json(), async (req, res) => {
    try {
      const authHeader = String(req.headers.authorization || "");
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const verified = await verifyAuthToken(token);
      if (!verified || !verified.email) {
        return res.status(401).json({ success: false, error: "Authentication required" });
      }

      const callerEmail = verified.email.toLowerCase();
      const { displayName, avatarUrl, phone, showEmail, showPhone, accountName, targetEmail } = req.body || {};

      let effectiveEmail = callerEmail;
      if (typeof targetEmail === "string" && targetEmail.trim() && targetEmail.trim().toLowerCase() !== callerEmail) {
        const callerIsAdmin = await isUserAdmin(callerEmail);
        if (!callerIsAdmin) {
          return res.status(403).json({ success: false, error: "Only administrators can update another user's profile." });
        }
        effectiveEmail = targetEmail.trim().toLowerCase();
      }

      let cleanAvatarUrl: string | undefined = undefined;
      if (typeof avatarUrl === "string") {
        const trimmedUrl = avatarUrl.trim();
        if (trimmedUrl) {
          let parsed: URL;
          try {
            parsed = new URL(trimmedUrl);
          } catch (_e) {
            return res.status(400).json({ success: false, error: "Please enter a valid http:// or https:// image URL." });
          }
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return res.status(400).json({ success: false, error: "Image link must start with http:// or https://." });
          }
          cleanAvatarUrl = trimmedUrl;
        } else {
          cleanAvatarUrl = "";
        }
      }

      const profileRef = adminDb.collection("user_profiles").doc(effectiveEmail);
      const snap = await profileRef.get();
      const existing = snap.exists ? (snap.data() as any) : null;
      const nowIso = new Date().toISOString();

      const fallbackAccountName = deriveNoticeAccountName(
        String(accountName || (effectiveEmail === callerEmail ? verified.name || "" : "")).trim(),
        effectiveEmail
      );
      const defaultAccountName = String(existing?.defaultAccountName || "").trim() || fallbackAccountName;
      const prevDisplayName = String(existing?.displayName || "").trim() || defaultAccountName;

      const nameHistory: Array<{ name: string; changedAt: string; source?: string }> =
        Array.isArray(existing?.nameHistory) ? [...existing.nameHistory] : [];

      if (nameHistory.length === 0) {
        nameHistory.push({
          name: prevDisplayName,
          changedAt: existing?.createdAt || nowIso,
          source: "Account Default"
        });
      }

      let finalDisplayName = prevDisplayName;
      if (typeof displayName === "string") {
        const trimmedName = displayName.trim();
        if (trimmedName) {
          if (trimmedName.length > 100) {
            return res.status(400).json({ success: false, error: "Display name must be 100 characters or less." });
          }
          if (trimmedName !== prevDisplayName) {
            nameHistory.push({
              name: trimmedName,
              changedAt: nowIso,
              source: effectiveEmail === callerEmail ? "Changed in Dashboard" : `Updated by Admin (${callerEmail})`
            });
          }
          finalDisplayName = trimmedName;
        }
      }

      const finalAvatarUrl = cleanAvatarUrl !== undefined
        ? cleanAvatarUrl
        : String(existing?.avatarUrl || "").trim();

      let finalPhone = String(existing?.phone || "").trim();
      if (typeof phone === "string") {
        const trimmedPhone = phone.trim();
        if (trimmedPhone.length > 40) {
          return res.status(400).json({ success: false, error: "Phone number must be 40 characters or less." });
        }
        finalPhone = trimmedPhone;
      }

      const finalShowEmail = typeof showEmail === "boolean" ? showEmail : existing?.showEmail === true;
      const finalShowPhone = typeof showPhone === "boolean" ? showPhone : existing?.showPhone === true;

      const updatedProfile = {
        kind: "user_profile",
        email: effectiveEmail,
        displayName: finalDisplayName,
        defaultAccountName,
        avatarUrl: finalAvatarUrl,
        phone: finalPhone,
        showEmail: finalShowEmail,
        showPhone: finalShowPhone,
        nameHistory,
        createdAt: existing?.createdAt || nowIso,
        updatedAt: nowIso
      };

      await profileRef.set(updatedProfile);
      cachedNoticeProfiles = null;
      cachedNoticeProfilesTime = 0;
      res.json({ success: true, profile: updatedProfile });
    } catch (err: any) {
      console.error("Failed to save user profile:", err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get("/api/admin/user-profiles", async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      const authHeader = String(req.headers.authorization || "");
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const verified = await verifyAuthToken(token);
      if (!verified || !verified.email || !(await isUserAdmin(verified.email))) {
        return res.status(403).json({ success: false, error: "Unauthorized: Admins only" });
      }

      const profilesSnap = await adminDb.collection("user_profiles").get();
      const profiles: any[] = [];
      profilesSnap.forEach((docSnap) => {
        const data = docSnap.data() as any;
        if (data && data.email) {
          profiles.push({ id: docSnap.id, ...data });
        }
      });
      profiles.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
      res.json({ success: true, profiles });
    } catch (err: any) {
      console.error("Failed to fetch admin user profiles:", err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get("/api/notice-board", async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");

      let viewerEmail = "";
      let viewerIsAdmin = false;
      const authHeader = String(req.headers.authorization || "");
      if (authHeader.startsWith("Bearer ")) {
        const token = authHeader.slice(7).trim();
        if (token) {
          const verified = await verifyAuthToken(token);
          if (verified && verified.email) {
            viewerEmail = verified.email.toLowerCase();
            viewerIsAdmin = await isUserAdmin(viewerEmail);
          }
        }
      }

      const forceFresh = req.query.fresh === "1" || req.query.fresh === "true";
      const [rawEvents, profileByEmail, adminEmails] = await Promise.all([
        getStrippedAllEvents(forceFresh),
        getCachedNoticeProfiles(forceFresh),
        getCachedAdminEmails(forceFresh)
      ]);

      const deriveSubmitterName = (ev: any, profile?: { displayName: string; avatarUrl: string }): string => {
        if (profile && profile.displayName) return profile.displayName;
        const explicit = String(ev.submitterName || ev.submittedByName || "").trim();
        if (explicit) return explicit;
        return deriveNoticeAccountName("", String(ev.submittedBy || ""));
      };

      const NOTICE_MAX_AGE_MS = 45 * 24 * 60 * 60 * 1000;
      const noticeAgeCutoffMs = Date.now() - NOTICE_MAX_AGE_MS;

      const noticeEvents = rawEvents
        .map((ev) => ({ uuid: ev.id, ...ev }))
        .filter((ev) => ev.hidden !== true && ev.hidden !== "true")
        .filter((ev) => {
          if (ev.onNoticeBoard === false || ev.onNoticeBoard === "false") return false;
          const submittedByLower = String(ev.submittedBy || "").trim().toLowerCase();
          if (submittedByLower && adminEmails.has(submittedByLower)) {
            return (ev.onNoticeBoard === true || ev.onNoticeBoard === "true") && Number(ev.noticeBoardRepostCount || 0) > 0;
          }
          const excelSrc = String(ev.excelFilename || "").trim();
          return excelSrc === "Single Form Submission" || ev.onNoticeBoard === true;
        })
        .map((ev) => {
          const categoryType = getEventCategoryType(ev);
          const datesDisplay = formatDatesDisplay(ev, categoryType);
          let timeDisplay = formatDisplayTimes(ev.times || "");
          if (!timeDisplay) {
            const { start, end } = getEventStartAndEndTimes(ev);
            if (start && end) timeDisplay = formatDisplayTimes(`${start} - ${end}`);
            else if (start) timeDisplay = start;
            else if (end) timeDisplay = formatDisplayTimes(end);
          }

          const rawMedia: string[] = [];
          if (Array.isArray(ev.mediaUrls)) {
            rawMedia.push(...ev.mediaUrls.filter(Boolean).map((u: any) => String(u).trim()));
          } else if (typeof ev.mediaUrls === "string" && ev.mediaUrls.trim()) {
            rawMedia.push(...ev.mediaUrls.split(",").map((u: string) => u.trim()).filter(Boolean));
          }
          if (ev.posterUrl && typeof ev.posterUrl === "string") {
            rawMedia.push(ev.posterUrl.trim());
          }
          const isValidNoticeImg = (u: string) => {
            if (!u || typeof u !== "string") return false;
            const lower = u.toLowerCase();
            return /^https?:\/\//i.test(u) && !lower.includes(".pdf") && !lower.includes(".doc") && !lower.includes(".ppt") && !lower.includes(".xls");
          };
          const origArr = Array.isArray(ev.mediaOriginalUrls) ? ev.mediaOriginalUrls.map((u: any) => String(u || "").trim()) : [];
          const fullArr = Array.isArray(ev.mediaFullUrls) ? ev.mediaFullUrls.map((u: any) => String(u || "").trim()) : [];
          const feedArr = Array.isArray(ev.mediaFeedUrls) ? ev.mediaFeedUrls.map((u: any) => String(u || "").trim()) : [];
          const dimsArr = Array.isArray(ev.mediaDimensions) ? ev.mediaDimensions : [];

          const baseMedia = origArr.length > 0 ? origArr : rawMedia;
          const seenOrig = new Set<string>();
          const mediaFeedImages: string[] = [];
          const mediaFullImages: string[] = [];
          const mediaOriginalImages: string[] = [];
          const mediaDimensions: Array<{ width: number; height: number }> = [];

          baseMedia.forEach((origUrl: string, idx: number) => {
            if (!isValidNoticeImg(origUrl) || seenOrig.has(origUrl)) return;
            seenOrig.add(origUrl);
            const feedCandidate = feedArr[idx] && isValidNoticeImg(feedArr[idx]) ? feedArr[idx] : "";
            const fullCandidate = fullArr[idx] && isValidNoticeImg(fullArr[idx]) ? fullArr[idx] : "";
            const d = dimsArr[idx] || {};
            const w = Number(d.feedWidth || d.fullWidth || d.originalWidth || d.width || 0);
            const h = Number(d.feedHeight || d.fullHeight || d.originalHeight || d.height || 0);
            mediaOriginalImages.push(origUrl);
            mediaFullImages.push(fullCandidate || origUrl);
            mediaFeedImages.push(feedCandidate || fullCandidate || origUrl);
            mediaDimensions.push({ width: w > 0 ? w : 0, height: h > 0 ? h : 0 });
          });

          const mediaImages = mediaFeedImages;
          const previewImage = mediaFeedImages[0] || "";

          const submittedByLower = String(ev.submittedBy || "").trim().toLowerCase();
          const submitterProfile = submittedByLower ? profileByEmail.get(submittedByLower) : undefined;
          const canDelete = Boolean(
            viewerEmail && (viewerIsAdmin || (submittedByLower && submittedByLower === viewerEmail))
          );

          const boardTimestamp = ev.noticeBoardAt || ev.updatedAt || ev.submittedAt || "";
          const sortTimeMs = boardTimestamp ? new Date(boardTimestamp).getTime() || 0 : 0;
          return {
            uuid: ev.id,
            id: ev.id,
            slug: createSlug(ev.title, ev.id),
            title: ev.title || "Untitled Event",
            type: ev.type || "",
            category: ev.category || "",
            categoryType,
            scheduleType: ev.scheduleType || "",
            startDate: ev.startDate || "",
            endDate: ev.endDate || "",
            rawDates: ev.dates || "",
            days: ev.days || "",
            datesDisplay,
            timeDisplay,
            venue: ev.venue || "",
            cost: ev.cost || "",
            audience: ev.audience || "",
            description: ev.description || "",
            contactPerson: ev.contactPerson || "",
            contact: ev.contact || "",
            whatsapp: ev.whatsapp || "",
            email: ev.email || "",
            website: ev.website || "",
            websiteLinks: Array.isArray(ev.websiteLinks) ? ev.websiteLinks : [],
            submitterName: deriveSubmitterName(ev, submitterProfile),
            submitterAvatarUrl: (submitterProfile && submitterProfile.avatarUrl) ? submitterProfile.avatarUrl : "",
            submitterEmail: (submitterProfile && submitterProfile.showEmail === true) ? submittedByLower : "",
            submitterPhone: (submitterProfile && submitterProfile.showPhone === true && submitterProfile.phone) ? submitterProfile.phone : "",
            canDelete,
            previewImage,
            mediaImages,
            mediaFeedImages,
            mediaFullImages,
            mediaOriginalImages,
            mediaDimensions,
            submittedAt: ev.submittedAt || "",
            updatedAt: ev.updatedAt || "",
            noticeBoardAt: ev.noticeBoardAt || "",
            noticeBoardRepostCount: Number(ev.noticeBoardRepostCount || 0),
            sortTimeMs,
          };
        })
        .filter((ev) => ev.sortTimeMs > 0 && ev.sortTimeMs >= noticeAgeCutoffMs)
        .sort((a, b) => a.sortTimeMs - b.sortTimeMs);

      res.json({ success: true, events: noticeEvents });
    } catch (err: any) {
      console.error("Failed to fetch notice board events:", err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  const noCache = (req: any, res: any, next: any) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    next();
  };

  const publicCache = (maxAgeSeconds: number) => (req: any, res: any, next: any) => {
    res.setHeader("Cache-Control", `public, max-age=${maxAgeSeconds}, must-revalidate`);
    next();
  };

  const escapeHtml = (str: any): string => {
    if (str === null || str === undefined) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  };

  const isPdfUrl = (url: string): boolean => {
    if (!url || typeof url !== "string") return false;
    return url.split("?")[0].toLowerCase().endsWith(".pdf") || url.toLowerCase().includes(".pdf");
  };

  const getPrimaryEventImage = (data: any): string => {
    const candidates: string[] = [];
    // Prefer optimized 1600px full WebP version when available for fast crisp display
    if (Array.isArray(data.mediaFullUrls)) {
      candidates.push(...data.mediaFullUrls.filter(Boolean).map((s: any) => String(s).trim()));
    }
    if (Array.isArray(data.mediaUrls)) {
      candidates.push(...data.mediaUrls.filter(Boolean));
    } else if (typeof data.mediaUrls === "string" && data.mediaUrls) {
      candidates.push(...data.mediaUrls.split(",").map((s: string) => s.trim()).filter(Boolean));
    }
    if (data.posterUrl) {
      if (Array.isArray(data.posterUrl)) {
        candidates.push(...data.posterUrl.filter(Boolean));
      } else if (typeof data.posterUrl === "string") {
        candidates.push(...data.posterUrl.split(",").map((s: string) => s.trim()).filter(Boolean));
      }
    }
    const imageCandidate = candidates.find((u) => {
      const lower = u.toLowerCase();
      return (
        /^https?:\/\//i.test(u) &&
        !isPdfUrl(u) &&
        !lower.includes(".doc") &&
        !lower.includes(".ppt") &&
        !lower.includes(".xls")
      );
    });
    return imageCandidate || DEFAULT_OG_IMAGE_URL;
  };

  let activeEventsCache: { timestamp: number; events: any[] } | null = null;

  const getActivePublicEvents = async () => {
    const now = Date.now();
    if (activeEventsCache && now - activeEventsCache.timestamp < 60_000) {
      return activeEventsCache.events;
    }

    const timeInfo = getCurrentTimeInfo("Asia/Kolkata");
    const todayStr = timeInfo.dateStr;
    const snapshot = await getDocs(collection(db, "events"));
    const rawEvents = snapshot.docs.map((docSnap) => ({ uuid: docSnap.id, id: docSnap.id, ...docSnap.data() } as any));

    const active = rawEvents
      .filter((data) => data.hidden !== true && data.hidden !== "true")
      .filter((data) => {
        let end = data.endDate || (data.originalHeaders && data.originalHeaders.endDate) || "";
        if (!end && data.dates) {
          const parts = String(data.dates).split(" to ");
          if (parts[1]) end = parts[1].trim();
          else if (parts[0]) end = parts[0].trim();
        }
        if (!end) {
          const start = data.startDate || (data.originalHeaders && data.originalHeaders.startDate) || "";
          if (start) {
            const category = String(data.category || "").toLowerCase().trim();
            const scheduleType = String(data.scheduleType || "").toLowerCase().trim();
            const daysStr = Array.isArray(data.days) ? data.days.join(" ") : String(data.days || "");
            const daysLower = daysStr.toLowerCase();
            const isDaily = daysLower.includes("daily") || daysLower.includes("every day") || daysLower.includes("everyday") || category.includes("daily");
            const isWeekly = category.includes("weekly") || scheduleType === "weekly" || scheduleType === "recurring" || Boolean(data.days);
            if (!isDaily && !isWeekly && /^\d{4}-\d{2}-\d{2}$/.test(start)) {
              return start >= todayStr;
            }
          }
          return true;
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(end)) {
          return end >= todayStr;
        }
        return true;
      })
      .map((data) => {
        const categoryType = getEventCategoryType(data);
        const datesDisplay = formatDatesDisplay(data, categoryType);
        let timeDisplay = formatDisplayTimes(data.times || "");
        if (!timeDisplay) {
          const { start, end } = getEventStartAndEndTimes(data);
          if (start && end) timeDisplay = formatDisplayTimes(`${start} - ${end}`);
          else if (start) timeDisplay = start;
          else if (end) timeDisplay = formatDisplayTimes(end);
        }
        const slug = createSlug(data.title, data.id);
        return {
          ...data,
          categoryType,
          datesDisplay,
          timeDisplay,
          slug,
        };
      });

    activeEventsCache = { timestamp: now, events: active };
    return active;
  };

  const buildEventMetaDescription = (data: any, datesDisplay: string, displayTimes: string): string => {
    const title = String(data.title || "Auroville Event").trim();
    const parts: string[] = [];
    if (datesDisplay) parts.push(datesDisplay);
    if (displayTimes) parts.push(displayTimes);
    if (data.venue) parts.push(`at ${String(data.venue).trim()}`);
    const prefix = parts.length > 0 ? `${title} (${parts.join(" • ")}) in Auroville.` : `${title} in Auroville.`;
    const rawDesc = String(data.description || "").replace(/\s+/g, " ").trim();
    let combined = rawDesc ? `${prefix} ${rawDesc}` : `${prefix} Explore schedules, location, and contact details on AuroConnect.`;
    if (combined.length > 158) {
      combined = combined.slice(0, 155).replace(/\s+\S*$/, "") + "...";
    }
    return combined;
  };

  const toIso24Time = (raw: string): string | null => {
    const s = String(raw || "").trim();
    if (!s) return null;
    const m24 = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (m24) {
      const h = Number(m24[1]);
      const min = Number(m24[2]);
      if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
        return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}:00`;
      }
    }
    const m12 = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
    if (m12) {
      let h = Number(m12[1]);
      const min = Number(m12[2] || "0");
      const mer = m12[3].toLowerCase();
      if (h === 12) h = mer === "am" ? 0 : 12;
      else if (mer === "pm") h += 12;
      if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
        return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}:00`;
      }
    }
    return null;
  };

  const resolveNextRecurringDate = (data: any): string | null => {
    const timeInfo = getCurrentTimeInfo("Asia/Kolkata");
    const todayIso = timeInfo.dateStr;
    const daysText = (Array.isArray(data.days) ? data.days.join(" ") : String(data.days || "")).toLowerCase();
    const catText = String(data.category || "").toLowerCase();
    if (daysText.includes("daily") || daysText.includes("every day") || daysText.includes("everyday") || catText.includes("daily")) {
      return todayIso;
    }
    const dayNames = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    const baseDate = new Date(`${todayIso}T00:00:00+05:30`);
    const matchedOffsets: number[] = [];
    for (let i = 0; i < 7; i++) {
      // Use IST day of week safely
      const d = new Date(baseDate.getTime() + i * 86400000);
      const istDay = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "Asia/Kolkata" }).format(d).toLowerCase();
      if (dayNames.includes(istDay) && (daysText.includes(istDay) || daysText.includes(istDay.slice(0, 3)))) {
        matchedOffsets.push(i);
      }
    }
    if (matchedOffsets.length > 0) {
      const nextDate = new Date(baseDate.getTime() + matchedOffsets[0] * 86400000);
      return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(nextDate);
    }
    return null;
  };

  const parseOfferPrice = (rawCost: string): string => {
    const s = String(rawCost || "").trim();
    if (!s) return "0";
    const lower = s.toLowerCase();
    if (/\bfree\b|\bno fee\b|\bno charge\b|\bopen to all\b|\bcomplimentary\b/.test(lower)) return "0";
    const numMatch = s.replace(/,/g, "").match(/(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)/i);
    if (numMatch) return numMatch[1];
    return "0";
  };

  const buildEventJsonLd = (data: any, canonicalUrl: string, imageUrl: string, metaDesc: string) => {
    const eventName = String(data.title || "Auroville Event").trim();
    const eventObj: any = {
      "@type": "Event",
      "@id": `${canonicalUrl}#event`,
      name: eventName,
      description: metaDesc,
      url: canonicalUrl,
      image: [imageUrl],
      eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
      eventStatus: "https://schema.org/EventScheduled",
      location: {
        "@type": "Place",
        name: data.venue || "Auroville",
        address: {
          "@type": "PostalAddress",
          streetAddress: data.venue || "Auroville",
          addressLocality: "Auroville",
          addressRegion: "Tamil Nadu",
          addressCountry: "IN",
        },
      },
      organizer: {
        "@type": "Organization",
        name: String(data.contactPerson || "").trim() || "AuroConnect Community",
        url: CANONICAL_ORIGIN,
      },
    };

    const { start: parsedStartTime, end: parsedEndTime } = getEventStartAndEndTimes(data);
    const startTimeIso = toIso24Time(data.startTime || parsedStartTime || "");
    const endTimeIso = toIso24Time(data.endTime || parsedEndTime || "");

    const rawStartDate = String(data.startDate || "").trim();
    const rawEndDate = String(data.endDate || "").trim();
    const effectiveStartDate = /^\d{4}-\d{2}-\d{2}$/.test(rawStartDate)
      ? rawStartDate
      : resolveNextRecurringDate(data);

    if (effectiveStartDate) {
      eventObj.startDate = startTimeIso ? `${effectiveStartDate}T${startTimeIso}+05:30` : effectiveStartDate;
      const effectiveEndDate = /^\d{4}-\d{2}-\d{2}$/.test(rawEndDate)
        ? rawEndDate
        : (endTimeIso ? effectiveStartDate : "");
      if (effectiveEndDate) {
        eventObj.endDate = endTimeIso ? `${effectiveEndDate}T${endTimeIso}+05:30` : effectiveEndDate;
      }
    }

    const rawCost = String(data.cost || "").trim();
    const submittedDateMatch = String(data.submittedAt || data.updatedAt || "").match(/^(\d{4}-\d{2}-\d{2})/);
    const offerObj: any = {
      "@type": "Offer",
      url: canonicalUrl,
      price: parseOfferPrice(rawCost),
      priceCurrency: "INR",
      availability: "https://schema.org/InStock",
    };
    if (rawCost) offerObj.description = rawCost;
    if (submittedDateMatch) offerObj.validFrom = submittedDateMatch[1];
    eventObj.offers = offerObj;

    const jsonLd = {
      "@context": "https://schema.org",
      "@graph": [
        eventObj,
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Home", item: `${CANONICAL_ORIGIN}/` },
            { "@type": "ListItem", position: 2, name: "Events", item: `${CANONICAL_ORIGIN}/events` },
            { "@type": "ListItem", position: 3, name: eventName, item: canonicalUrl },
          ],
        },
      ],
    };
    return JSON.stringify(jsonLd).replace(/</g, "\\u003c");
  };

  const buildEventSsrContent = (data: any, datesDisplay: string, displayTimes: string, imageUrl: string) => {
    const title = escapeHtml(data.title || "Event Details");
    const typeLabel = escapeHtml(data.type || "EVENT");
    const categoryLabel = escapeHtml(data.category || "");
    const venue = escapeHtml(data.venue || "");
    const cost = escapeHtml(data.cost || "");
    const audience = escapeHtml(data.audience || "");
    const contactPerson = escapeHtml(data.contactPerson || "");
    const rawDesc =
      data.description ||
      (data.originalHeaders
        ? data.originalHeaders.description ||
          data.originalHeaders.details ||
          data.originalHeaders.about ||
          data.originalHeaders["event description"] ||
          data.originalHeaders["description / details"] ||
          ""
        : "");
    const descHtml = escapeHtml(String(rawDesc || "").trim()).replace(/\n/g, "<br>");

    const ssrHeader = `
      <div class="sheet-main-header-content" style="width: 100%; display: flex; flex-direction: column; align-items: stretch; gap: 4px; padding: 2px 0 6px; box-sizing: border-box;">
        <div class="ec-topbar" style="display: flex; justify-content: space-between; width: 100%; margin-bottom: 2px;">
          <span class="ec-type" style="font-weight: 700; font-size: clamp(0.72rem, 0.69rem + 0.1vw, 0.77rem); text-transform: uppercase; color: var(--accent);">${typeLabel}</span>
          <span class="ec-date" style="font-size: clamp(0.72rem, 0.69rem + 0.1vw, 0.77rem); font-weight: 600; color: var(--text-secondary);">${categoryLabel}</span>
        </div>
        <h1 style="margin: 4px 0; font-size: clamp(1.04rem, 0.98rem + 0.28vw, 1.16rem); font-weight: 800; line-height: 1.3; color: var(--text); text-align: center;">${title}</h1>
        ${
          datesDisplay || displayTimes || venue
            ? `<div class="ec-below-title" style="display: flex; flex-direction: column; gap: 4px; margin-top: 4px; padding-top: 8px; border-top: 1px solid var(--border);">
                ${datesDisplay ? `<div style="font-size: clamp(0.86rem, 0.83rem + 0.16vw, 0.94rem); line-height: 1.35; text-align: left;">📅 Date / Days: <strong>${escapeHtml(datesDisplay)}</strong></div>` : ""}
                ${displayTimes ? `<div style="font-size: clamp(0.86rem, 0.83rem + 0.16vw, 0.94rem); line-height: 1.35; text-align: left;">🕒 Time: <strong>${escapeHtml(displayTimes)}</strong></div>` : ""}
                ${venue ? `<div style="font-size: clamp(0.86rem, 0.83rem + 0.16vw, 0.94rem); line-height: 1.35; text-align: left;">📍 Location: <strong>${venue}</strong></div>` : ""}
              </div>`
            : ""
        }
      </div>`;

    const ssrBody = `
      <div class="event-card" style="padding: 16px;">
        ${
          imageUrl && imageUrl !== DEFAULT_LOGO_URL && imageUrl !== DEFAULT_OG_IMAGE_URL
            ? `<div style="margin-bottom: 16px;"><img src="${escapeAttr(imageUrl)}" alt="${title}" loading="eager" decoding="async" style="width: 100%; max-height: 420px; object-fit: cover; border-radius: 12px;"></div>`
            : ""
        }
        <div class="details-boxes-grid">
          ${cost ? `<div class="detail-box"><div class="detail-box-title">Contribution</div><div class="detail-box-content">${cost}</div></div>` : ""}
          ${audience ? `<div class="detail-box"><div class="detail-box-title">Key Info</div><div class="detail-box-content">${audience}</div></div>` : ""}
          ${contactPerson ? `<div class="detail-box"><div class="detail-box-title">Contact</div><div class="detail-box-content">${contactPerson}</div></div>` : ""}
          ${descHtml ? `<div class="detail-box"><div class="detail-box-title">Description</div><div class="detail-box-content">${descHtml}</div></div>` : ""}
        </div>
      </div>`;

    return { ssrHeader, ssrBody };
  };

  app.get("/robots.txt", publicCache(3600), (req, res) => {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.send(
      [
        "User-agent: *",
        "Allow: /",
        "Disallow: /dashboard",
        "Disallow: /dashboard.html",
        "Disallow: /admin",
        "Disallow: /admin.html",
        "Disallow: /api/",
        "",
        `Sitemap: ${CANONICAL_ORIGIN}/sitemap.xml`,
      ].join("\n")
    );
  });

  const renderNotFoundHtml = (
    pageTitle = "Page Not Found – AuroConnect | Auroville",
    heading = "Page not found",
    message = "The page you are looking for does not exist or may have moved."
  ) => `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(pageTitle)}</title>
  <meta name="robots" content="noindex, nofollow">
  <link rel="icon" href="/favicon.ico" sizes="any" />
  <link rel="icon" type="image/png" sizes="48x48" href="/favicon-48.png" />
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
  <link rel="manifest" href="/manifest.json">
  <style>
    body { margin: 0; font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif; background: #F5F0EB; color: #3D2314; display: flex; min-height: 100vh; align-items: center; justify-content: center; padding: 1.5rem; box-sizing: border-box; }
    .card { max-width: 460px; width: 100%; background: #FFFFFF; border: 1px solid #E6DDD5; border-radius: 14px; padding: 2rem; text-align: center; box-shadow: 0 8px 24px rgba(61,35,20,0.08); }
    h1 { margin: 0 0 0.5rem; font-size: 1.45rem; color: #C85A32; }
    p { margin: 0 0 1.25rem; font-size: 0.95rem; color: #6E5D4F; line-height: 1.5; }
    .actions { display: flex; gap: 0.75rem; justify-content: center; flex-wrap: wrap; }
    a { text-decoration: none; font-weight: 600; font-size: 0.92rem; padding: 0.65rem 1.15rem; border-radius: 8px; }
    .primary { background: #C85A32; color: #FFFFFF; }
    .secondary { background: #F5F0EB; color: #3D2314; border: 1px solid #E6DDD5; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(heading)}</h1>
    <p>${escapeHtml(message)}</p>
    <div class="actions">
      <a href="/events" class="primary">Browse Events</a>
      <a href="/" class="secondary">Go Home</a>
    </div>
  </div>
</body>
</html>`;

  const renderEventNotFoundHtml = () =>
    renderNotFoundHtml(
      "Event Not Found – AuroConnect | Auroville",
      "Event not found",
      "This event may have been removed or the link may be outdated."
    );

  const serveManifest = (req: any, res: any) => {
    const candidates = [
      path.join(process.cwd(), "public", "manifest.json"),
      path.join(process.cwd(), "dist", "manifest.json"),
    ];
    const manifestPath = candidates.find((p) => fs.existsSync(p));
    if (!manifestPath) {
      return res.status(404).json({ error: "Manifest not found" });
    }
    res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
    res.sendFile(manifestPath);
  };

  app.get("/manifest.json", publicCache(3600), serveManifest);
  app.get("/site.webmanifest", publicCache(3600), serveManifest);

  app.get("/sitemap.xml", publicCache(300), async (req, res) => {
    try {
      const todayIso = getCurrentTimeInfo("Asia/Kolkata").dateStr;
      const staticPages = [
        { path: "/", changefreq: "daily", priority: "1.0", lastmod: todayIso },
        { path: "/events", changefreq: "daily", priority: "0.9", lastmod: todayIso },
        { path: "/about", changefreq: "monthly", priority: "0.7" },
        { path: "/submit", changefreq: "monthly", priority: "0.6" },
        { path: "/contact", changefreq: "monthly", priority: "0.5" },
        { path: "/privacy", changefreq: "yearly", priority: "0.3" },
        { path: "/terms", changefreq: "yearly", priority: "0.3" },
      ];

      const events = await getActivePublicEvents();
      const urlEntries: string[] = [];

      for (const page of staticPages) {
        urlEntries.push(
          `  <url>\n    <loc>${CANONICAL_ORIGIN}${page.path}</loc>\n${
            page.lastmod ? `    <lastmod>${page.lastmod}</lastmod>\n` : ""
          }    <changefreq>${page.changefreq}</changefreq>\n    <priority>${page.priority}</priority>\n  </url>`
        );
      }

      for (const ev of events) {
        const rawMod = ev.updatedAt || ev.submittedAt || "";
        const modMatch = String(rawMod).match(/^(\d{4}-\d{2}-\d{2})/);
        const lastmodTag = modMatch ? `    <lastmod>${modMatch[1]}</lastmod>\n` : "";
        urlEntries.push(
          `  <url>\n    <loc>${escapeHtml(`${CANONICAL_ORIGIN}/event/${ev.slug}`)}</loc>\n${lastmodTag}    <changefreq>daily</changefreq>\n    <priority>0.8</priority>\n  </url>`
        );
      }

      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urlEntries.join("\n")}\n</urlset>`;
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      res.send(xml);
    } catch (err) {
      console.error("Error generating sitemap.xml:", err);
      res.status(500).send("Error generating sitemap");
    }
  });

  app.get("/events", publicCache(300), async (req, res) => {
    try {
      const events = await getActivePublicEvents();
      const sorted = [...events].sort((a, b) => {
        const ad = String(a.startDate || "9999-99-99");
        const bd = String(b.startDate || "9999-99-99");
        if (ad !== bd) return ad.localeCompare(bd);
        return String(a.title || "").localeCompare(String(b.title || ""));
      });

      const listItemsHtml = sorted
        .map((ev) => {
          const title = escapeHtml(ev.title || "Auroville Event");
          const metaParts = [ev.datesDisplay, ev.timeDisplay, ev.venue].filter(Boolean).map((p) => escapeHtml(String(p)));
          const category = escapeHtml(ev.category || "Event");
          return `<article class="event-item">
            <div class="event-meta-top">${category}</div>
            <h2><a href="/event/${escapeAttr(ev.slug)}">${title}</a></h2>
            ${metaParts.length > 0 ? `<div class="event-meta">${metaParts.join(" • ")}</div>` : ""}
          </article>`;
        })
        .join("\n");

      const itemListJsonLd = JSON.stringify({
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "CollectionPage",
            "@id": `${CANONICAL_ORIGIN}/events#page`,
            url: `${CANONICAL_ORIGIN}/events`,
            name: "Upcoming Events & Workshops – AuroConnect | Auroville",
            description: "Browse upcoming events, workshops, exhibitions, and gatherings in Auroville on AuroConnect.",
            inLanguage: "en",
            isPartOf: { "@id": `${CANONICAL_ORIGIN}/#website` },
          },
          {
            "@type": "ItemList",
            name: "Upcoming Auroville Events",
            numberOfItems: sorted.length,
            itemListElement: sorted.slice(0, 100).map((ev, idx) => ({
              "@type": "ListItem",
              position: idx + 1,
              name: String(ev.title || "Auroville Event"),
              url: `${CANONICAL_ORIGIN}/event/${ev.slug}`,
            })),
          },
          {
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "Home", item: `${CANONICAL_ORIGIN}/` },
              { "@type": "ListItem", position: 2, name: "Events", item: `${CANONICAL_ORIGIN}/events` },
            ],
          },
        ],
      }).replace(/</g, "\\u003c");

      const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Upcoming Events &amp; Workshops – AuroConnect | Auroville</title>
  <meta name="description" content="Browse upcoming events, workshops, exhibitions, and gatherings in Auroville on AuroConnect. Explore schedules, venues, and details.">
  <meta name="robots" content="index, follow">
  <link rel="canonical" href="${CANONICAL_ORIGIN}/events">
  <link rel="icon" href="/favicon.ico" sizes="any" />
  <link rel="icon" type="image/png" sizes="48x48" href="/favicon-48.png" />
  <link rel="icon" type="image/png" sizes="96x96" href="/favicon-96.png" />
  <link rel="icon" type="image/png" sizes="192x192" href="/favicon-192.png" />
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
  <link rel="manifest" href="/manifest.json">
  <meta property="og:title" content="Upcoming Events &amp; Workshops – AuroConnect | Auroville">
  <meta property="og:description" content="Browse upcoming events, workshops, exhibitions, and gatherings in Auroville on AuroConnect.">
  <meta property="og:image" content="${DEFAULT_OG_IMAGE_URL}">
  <meta property="og:image:type" content="image/jpeg">
  <meta property="og:image:width" content="600">
  <meta property="og:image:height" content="600">
  <meta property="og:image:alt" content="AuroConnect – Discover, Explore &amp; Navigate Auroville">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${CANONICAL_ORIGIN}/events">
  <meta property="og:site_name" content="AuroConnect">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="Upcoming Events &amp; Workshops – AuroConnect | Auroville">
  <meta name="twitter:description" content="Browse upcoming events, workshops, exhibitions, and gatherings in Auroville on AuroConnect.">
  <meta name="twitter:image" content="${DEFAULT_OG_IMAGE_URL}">
  <script async src="https://www.googletagmanager.com/gtag/js?id=G-39E75ED7Q6"></script>
  <script>
    window.dataLayer = window.dataLayer || [];
    function gtag(){dataLayer.push(arguments);}
    gtag('js', new Date());
    gtag('config', 'G-39E75ED7Q6');
  </script>
  <script type="application/ld+json">${itemListJsonLd}</script>
  <style>
    :root { --accent: #C85A32; --bg: #F5F0EB; --surface: #FFFFFF; --text: #3D2314; --text-secondary: #6E5D4F; --border: #E6DDD5; }
    @media (prefers-color-scheme: dark) {
      :root { --bg: #1A1715; --surface: #24201D; --text: #F5E8DF; --text-secondary: #C4B5A5; --border: #3A342E; --accent: #E07A5F; }
    }
    body { margin: 0; font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
    header { background: var(--surface); border-bottom: 1px solid var(--border); padding: 1rem 1.25rem; }
    .head-inner { max-width: 860px; margin: 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap; }
    .brand { font-weight: 800; color: var(--accent); text-decoration: none; font-size: 1.1rem; }
    nav { display: flex; gap: 1rem; font-size: 0.9rem; }
    nav a { color: var(--text-secondary); text-decoration: none; font-weight: 600; }
    main { max-width: 860px; margin: 0 auto; padding: 1.5rem 1.25rem 3rem; }
    h1 { margin: 0 0 0.35rem; font-size: 1.55rem; }
    .subtitle { margin: 0 0 1.25rem; color: var(--text-secondary); font-size: 0.95rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 0.9rem; }
    .event-item { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 1rem; }
    .event-meta-top { font-size: 0.72rem; font-weight: 700; text-transform: uppercase; color: var(--accent); letter-spacing: 0.04em; margin-bottom: 0.25rem; }
    .event-item h2 { margin: 0 0 0.35rem; font-size: 1rem; line-height: 1.35; }
    .event-item h2 a { color: var(--text); text-decoration: none; }
    .event-item h2 a:hover { color: var(--accent); text-decoration: underline; }
    .event-meta { font-size: 0.84rem; color: var(--text-secondary); }
  </style>
</head>
<body>
  <header>
    <div class="head-inner">
      <a class="brand" href="/">AuroConnect</a>
      <nav>
        <a href="/?tab=notice-board">Notice Board</a>
        <a href="/submit">Submit Event</a>
        <a href="/about">About</a>
      </nav>
    </div>
  </header>
  <main>
    <h1>Upcoming Events &amp; Workshops in Auroville</h1>
    <p class="subtitle">Discover, Explore &amp; Navigate Auroville — ${sorted.length} active listing${sorted.length === 1 ? "" : "s"}.</p>
    <div class="grid">${listItemsHtml || "<p>No active events listed right now.</p>"}</div>
  </main>
</body>
</html>`;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.send(html);
    } catch (err) {
      console.error("Error serving /events directory:", err);
      res.status(500).send("Server Error");
    }
  });

  app.get("/events.html", (req, res) => {
    const qIdx = req.originalUrl.indexOf("?");
    const qs = qIdx !== -1 ? req.originalUrl.slice(qIdx) : "";
    res.redirect(301, `/events${qs}`);
  });

  const resolveStaticPath = (filename: string) => {
    const prodPath = path.join(process.cwd(), "dist", filename);
    if (process.env.NODE_ENV === "production" && fs.existsSync(prodPath)) {
      return prodPath;
    }
    return path.join(process.cwd(), filename);
  };

  app.get("/event/:slug", publicCache(60), async (req, res) => {
    try {
        const slug = req.params.slug;
        const idMatch = slug.match(/-([a-zA-Z0-9]+)$/);
        if (!idMatch) return res.status(404).send(renderEventNotFoundHtml());
        const id = idMatch[1];
        
        const docSnap = await getDoc(doc(db, "events", id));
        if (!docSnap.exists()) return res.status(404).send(renderEventNotFoundHtml());
        
        const data = docSnap.data();
        const canonicalSlug = createSlug(data.title, id);
        if (slug !== canonicalSlug) {
          const qIdx = req.originalUrl.indexOf("?");
          const qs = qIdx !== -1 ? req.originalUrl.slice(qIdx) : "";
          return res.redirect(301, `/event/${canonicalSlug}${qs}`);
        }

        let displayTimes = formatDisplayTimes(data.times || "");
        if (!displayTimes) {
          const { start, end } = getEventStartAndEndTimes(data);
          if (start && end) {
            displayTimes = formatDisplayTimes(`${start} - ${end}`);
          } else if (start) {
            displayTimes = start;
          } else if (end) {
            displayTimes = formatDisplayTimes(end);
          }
        }
        const categoryType = getEventCategoryType(data);
        const datesDisplay = formatDatesDisplay(data, categoryType);
        const canonicalUrl = `${CANONICAL_ORIGIN}/event/${canonicalSlug}`;
        const rawTitle = String(data.title || "Event Details").trim();
        const titleSuffix = " – AuroConnect | Auroville";
        const shortSuffix = " | Auroville";
        const metaTitle =
          rawTitle.length + titleSuffix.length <= 60
            ? `${rawTitle}${titleSuffix}`
            : rawTitle.length + shortSuffix.length <= 60
              ? `${rawTitle}${shortSuffix}`
              : `${rawTitle.slice(0, 60 - shortSuffix.length - 3).trim()}...${shortSuffix}`;
        const metaDesc = buildEventMetaDescription(data, datesDisplay, displayTimes || data.times || "");
        const ogImage = getPrimaryEventImage(data);
        const isDefaultOg = ogImage === DEFAULT_OG_IMAGE_URL;
        const ogImageMeta = isDefaultOg
          ? `<meta property="og:image:type" content="image/jpeg">\n    <meta property="og:image:width" content="600">\n    <meta property="og:image:height" content="600">\n    <meta property="og:image:alt" content="AuroConnect – Discover, Explore &amp; Navigate Auroville">`
          : `<meta property="og:image:alt" content="${escapeAttr(rawTitle)} – Auroville">`;
        const twitterCardType = isDefaultOg ? "summary" : "summary_large_image";
        const isHidden = data.hidden === true || data.hidden === "true";
        const robotsContent = isHidden ? "noindex, nofollow" : "index, follow";
        const eventJsonLd = buildEventJsonLd({ id, ...data }, canonicalUrl, ogImage, metaDesc);
        const { ssrHeader, ssrBody } = buildEventSsrContent(data, datesDisplay, displayTimes || data.times || "", ogImage);

        let html = fs.readFileSync(resolveStaticPath("event_details.html"), "utf8");
        const profileByEmail = await getCachedNoticeProfiles();
        const publicEvent = sanitizePublicEvent({ id, ...data, times: displayTimes || data.times });
        attachSubmitterProfileToEvent(publicEvent, data, profileByEmail);
        const eventJson = JSON.stringify(publicEvent)
          .replace(/</g, "\\u003c")
          .replace(/\u2028/g, "\\u2028")
          .replace(/\u2029/g, "\\u2029");
        html = html
          .replace(/\{\{EVENT_META_TITLE\}\}/g, () => escapeHtml(metaTitle))
          .replace(/\{\{EVENT_META_DESCRIPTION\}\}/g, () => escapeAttr(metaDesc))
          .replace(/\{\{EVENT_ROBOTS\}\}/g, () => robotsContent)
          .replace(/\{\{EVENT_CANONICAL_URL\}\}/g, () => escapeAttr(canonicalUrl))
          .replace(/\{\{EVENT_OG_IMAGE\}\}/g, () => escapeAttr(ogImage))
          .replace("{{EVENT_OG_IMAGE_META}}", () => ogImageMeta)
          .replace("{{EVENT_TWITTER_CARD}}", () => twitterCardType)
          .replace("{{EVENT_JSONLD}}", () => eventJsonLd)
          .replace("{{EVENT_SSR_HEADER}}", () => ssrHeader)
          .replace("{{EVENT_SSR_HTML}}", () => ssrBody)
          .replace("{{EVENT_DATA}}", () => eventJson);
        res.send(html);
    } catch (err) {
        console.error("Error serving event details page:", err);
        res.status(500).send("Server Error");
    }
  });

  const redirectToCleanPath = (cleanPath: string) => (req: any, res: any) => {
    const qIdx = req.originalUrl.indexOf("?");
    const qs = qIdx !== -1 ? req.originalUrl.slice(qIdx) : "";
    res.redirect(301, `${cleanPath}${qs}`);
  };

  app.get("/index.html", redirectToCleanPath("/"));

  app.get("/submit", noCache, (req, res) => {
    res.sendFile(resolveStaticPath("submit.html"));
  });

  app.get("/submit.html", redirectToCleanPath("/submit"));

  app.get("/dashboard", noCache, (req, res) => {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.sendFile(resolveStaticPath("dashboard.html"));
  });

  app.get("/dashboard.html", redirectToCleanPath("/dashboard"));

  app.get("/admin", noCache, (req, res) => {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.sendFile(resolveStaticPath("admin.html"));
  });

  app.get("/admin.html", redirectToCleanPath("/admin"));

  app.get("/contact", publicCache(300), (req, res) => {
    res.sendFile(resolveStaticPath("contact.html"));
  });

  app.get("/contact.html", redirectToCleanPath("/contact"));

  app.get("/about", publicCache(300), (req, res) => {
    res.sendFile(resolveStaticPath("about.html"));
  });

  app.get("/about.html", redirectToCleanPath("/about"));

  app.get("/privacy", publicCache(300), (req, res) => {
    res.sendFile(resolveStaticPath("privacy.html"));
  });

  app.get("/privacy.html", redirectToCleanPath("/privacy"));

  app.get("/terms", publicCache(300), (req, res) => {
    res.sendFile(resolveStaticPath("terms.html"));
  });

  app.get("/terms.html", redirectToCleanPath("/terms"));

  app.get("/common.js", (req, res) => {
    res.setHeader("Content-Type", "application/javascript");
    res.sendFile(resolveStaticPath("common.js"));
  });

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "custom",
    });
    app.get("/", async (req, res, next) => {
      try {
        const indexPath = path.join(process.cwd(), "index.html");
        const rawHtml = fs.readFileSync(indexPath, "utf8");
        const html = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        res.status(200).setHeader("Content-Type", "text/html; charset=utf-8").send(html);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  } else {
    app.get("/", (req, res) => {
      res.sendFile(path.join(process.cwd(), "dist", "index.html"));
    });
    app.use((req, res, next) => {
      const p = req.path.toLowerCase();
      if (p === "/server.cjs" || p === "/server.cjs.map" || p.endsWith(".map")) {
        return res.status(404).type("text/plain").send("Not found");
      }
      next();
    });
    app.use(express.static(path.join(process.cwd(), "dist")));
  }

  // Real HTTP 404 handler (avoids Soft 404s on unknown routes in both dev and production)
  app.use((req, res) => {
    if (req.path.startsWith("/api/")) {
      return res.status(404).json({ error: "Not found" });
    }
    const ext = path.extname(req.path).toLowerCase();
    if (ext && ext !== ".html" && ext !== ".htm") {
      return res.status(404).type("text/plain").send("Not found");
    }
    res.status(404).setHeader("Content-Type", "text/html; charset=utf-8").send(renderNotFoundHtml());
  });

  async function saveChatSession(sessionId: string, history: any[], userId?: string) {
    try {
      const now = new Date();
      const expireDate = new Date(now.getTime() + 45 * 24 * 60 * 60 * 1000); // 45 days in the future
      const updateData: any = {
        messages: history,
        updatedAt: now.toISOString(),
        expireAt: expireDate.toISOString()
      };
      if (userId) {
        updateData.userId = userId;
      }
      await adminDb.collection("chat_sessions").doc(sessionId).set(updateData, { merge: true });
    } catch (err) {
      console.error("Error saving chat session history to Firestore:", err);
    }
  }

  const wss = new WebSocketServer({ server, maxPayload: 16384 });

  wss.on("connection", (ws, req) => {
    // Parse /ws/chat/:sessionId?userId=...
    let sessionId = `sess_${Math.random().toString(36).slice(2, 11)}`;
    let sessionUserId: string | undefined = undefined;

    try {
      const reqUrl = req.url || "";
      const urlObj = new URL(reqUrl, "http://localhost");
      const sessionMatch = urlObj.pathname.match(/\/ws\/chat\/(.+)/);
      if (sessionMatch) {
        const candidateId = decodeURIComponent(sessionMatch[1]).trim();
        if (/^[a-zA-Z0-9_-]{1,128}$/.test(candidateId)) {
          sessionId = candidateId;
        }
      }
      const qpUserId = urlObj.searchParams.get("userId");
      if (qpUserId && qpUserId.length <= 160) {
        sessionUserId = qpUserId.trim();
      }
    } catch (urlParseErr) {
      const sessionMatch = req.url?.match(/\/ws\/chat\/([^?]+)/);
      if (sessionMatch && /^[a-zA-Z0-9_-]{1,128}$/.test(sessionMatch[1])) {
        sessionId = sessionMatch[1];
      }
    }

    // Store active WebSocket client by sessionId
    if (!activeWsClients.has(sessionId)) {
      activeWsClients.set(sessionId, new Set());
    }
    activeWsClients.get(sessionId)!.add(ws);

    ws.on("close", () => {
      const set = activeWsClients.get(sessionId);
      if (set) {
        set.delete(ws);
        if (set.size === 0) activeWsClients.delete(sessionId);
      }
    });

    // Initialize per-session chat history
    let chatHistory: any[] = [];

    const WELCOME_MESSAGE =
      "🌟 Welcome to Auroville Explorer! 🌟\n\n" +
      "I am your AI companion, here to help you explore and experience Auroville. 🌿✨\n\n" +
      "Auroville is a place to experience yourself and the world differently—to grow, create, and connect.\n\n" +
      "Whether you're visiting, volunteering, newly arrived, or have been part of the community for years, there's always something new to discover and learn.\n\n" +
      "Curious about Auroville or looking for something specific? Just ask.\n\n" +
      "If you find AuroConnect helpful and would like to support this project, you’re warmly welcome to connect with us through the Contact or Contribute tabs in the main menu. Every connection, contribution, and bit of feedback helps us grow. 💚\n\n" +
      "Let's explore Auroville together. 💫";

    // Load from Firestore
    const loadSessionHistory = async () => {
      try {
        const docSnap = await adminDb.collection("chat_sessions").doc(sessionId).get();
        if (docSnap.exists) {
          const data = docSnap.data();
          if (data && Array.isArray(data.messages)) {
            const updatedAtMs = data.updatedAt ? new Date(data.updatedAt).getTime() : Date.now();
            const isExpired = Date.now() - updatedAtMs > 45 * 24 * 60 * 60 * 1000; // 45 days
            if (isExpired) {
              await adminDb.collection("chat_sessions").doc(sessionId).delete();
              console.log(`Deleted expired session ${sessionId} upon load attempt.`);
              return false;
            }
            chatHistory = data.messages.map(m => ({
              ...m,
              timestamp: m.timestamp || updatedAtMs
            }));
            if (chatHistory.length > 0) {
              const convertedHistory = chatHistory.map(m => {
                let content = m.text || "";
                if (content.includes("Hello! I am **AuroConnect**") || content.includes("events and happenings in Auroville")) {
                  content = WELCOME_MESSAGE;
                }
                return {
                  role: m.role,
                  content: content
                };
              });
              ws.send(JSON.stringify({
                type: "history_load",
                content: convertedHistory
              }));
              return true;
            }
          }
        }
      } catch (err) {
        console.error("Error loading chat session history from Firestore:", err);
      }
      return false;
    };

    loadSessionHistory().then((hasHistory) => {
      if (!hasHistory) {
        // Fetch a random Savitri quote to embed inside the welcome message
        let savitriPart = "";
        if (savitriLines && savitriLines.length > 0) {
            try {
                let attempts = 0;
                let quote = null;
                while (attempts < 100) {
                    const idx = Math.floor(Math.random() * (savitriLines.length - 4));
                    const first = savitriLines[idx];
                    const second = savitriLines[idx + 1];
                    const third = savitriLines[idx + 2];
                    const fourth = savitriLines[idx + 3];
                    if (first && second && third && fourth &&
                        first.canto === fourth.canto && 
                        first.book === fourth.book &&
                        first.text !== second.text && 
                        second.text !== third.text && 
                        third.text !== fourth.text) {
                        quote = {
                            lines: [first.text, second.text, third.text, fourth.text],
                            bookTitle: first.bookTitle,
                            cantoTitle: first.cantoTitle,
                            book: first.book,
                            canto: first.canto
                        };
                        break;
                    }
                    attempts++;
                }
                if (!quote) {
                    const firstFour = savitriLines.slice(0, 4);
                    quote = {
                        lines: firstFour.map(l => l.text),
                        bookTitle: savitriLines[0].bookTitle,
                        cantoTitle: savitriLines[0].cantoTitle,
                        book: savitriLines[0].book,
                        canto: savitriLines[0].canto
                    };
                }
                
                savitriPart = `\n\n---\n\n✨ **Savitri Verse for Reflection** ✨\n\n> *“${quote.lines.join("”*<br>*“")}”*\n>\n> — **Sri Aurobindo**, *Savitri (${quote.book} • ${quote.canto})*`;
            } catch (quoteErr) {
                console.error("Error generating Savitri quote for welcome message:", quoteErr);
            }
        }

        // Send welcome if there's no history
        ws.send(JSON.stringify({ 
            type: "welcome", 
            content: WELCOME_MESSAGE + savitriPart
        }));
      }
    });

    ws.on("message", async (msg) => {
        try {
            const rawStr = msg.toString();
            if (rawStr.length > 16384) return;
            const data = JSON.parse(rawStr);
            const text = typeof data.message === "string" ? data.message.trim().slice(0, 4000) : "";
            const timeZone = typeof data.timeZone === "string" && data.timeZone.length <= 64 ? data.timeZone : "Asia/Kolkata";
            if (typeof data.userId === "string" && data.userId.length <= 160 && !sessionUserId) {
                sessionUserId = data.userId.trim();
            }
            if (!text) return;

            if (text.startsWith("#DETAILS_COMMAND::")) {
                 const uuid = text.split("::")[1];
                 const details = await getEventDetails(uuid);
                 ws.send(JSON.stringify({ type: "modal", content: details }));
                 return;
            }

            const lowerText = text.toLowerCase().trim();
            if (
                lowerText.includes("show daily events") || 
                lowerText.includes("pull down all diary events") || 
                lowerText.includes("pull down all daily events") || 
                lowerText.includes("show daily")
            ) {
                ws.send(JSON.stringify({ type: "start_stream" }));
                ws.send(JSON.stringify({ type: "stream_chunk", chunk: "<i>☀️ Pulling down all daily events...</i>\n\n" }));
                const rawEvents = await searchAurovilleEvents("", "broad", undefined, undefined, undefined, undefined, undefined, true, timeZone);
                let botReply = "";
                if (Array.isArray(rawEvents)) {
                    const output = formatDailyEventsOnly(rawEvents);
                    botReply = output;
                    ws.send(JSON.stringify({ type: "stream_chunk", chunk: output }));
                } else {
                    botReply = "Failed to load daily events.";
                    ws.send(JSON.stringify({ type: "stream_chunk", chunk: botReply }));
                }
                chatHistory.push({ role: "user", text: text, timestamp: Date.now() });
                chatHistory.push({ role: "model", text: botReply, timestamp: Date.now() });
                await saveChatSession(sessionId, chatHistory, sessionUserId);
                return;
            }

            if (lowerText === "no, thank you" || lowerText === "no" || lowerText === "no thanks" || lowerText === "no, thanks") {
                ws.send(JSON.stringify({ type: "start_stream" }));
                ws.send(JSON.stringify({ type: "stream_chunk", chunk: "No problem! Let me know if you need help finding any other events." }));
                chatHistory.push({ role: "user", text: text, timestamp: Date.now() });
                chatHistory.push({ role: "model", text: "No problem! Let me know if you need help finding any other events.", timestamp: Date.now() });
                await saveChatSession(sessionId, chatHistory, sessionUserId);
                return;
            }

            await handleStreamingChat(text, ws, chatHistory, timeZone);
            await saveChatSession(sessionId, chatHistory, sessionUserId);
        } catch (e) {
            console.error("WS Parse Error:", e);
        }
    });

  });

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`🚀 Server listening on port ${PORT}`);
    setTimeout(() => {
      getStrippedAllEvents(false).catch(() => {});
      getCachedNoticeProfiles(false).catch(() => {});
    }, 500);
  });
}

createServer();
