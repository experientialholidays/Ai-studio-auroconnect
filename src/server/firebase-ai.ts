import fs from "fs";
import path from "path";
import { initializeApp as initAdminApp, getApp, getApps } from "firebase-admin/app";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { initializeApp } from "firebase/app";
import { getFirestore, doc, getDoc, collection, query, where, getDocs } from "firebase/firestore";
import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";

dotenv.config();

export const firebaseConfig = {
  apiKey: "AIzaSyDZ87VkavGphOCIOfD3a-nhOSxI2wcpuMg",
  authDomain: "auro-connect.firebaseapp.com",
  projectId: "auro-connect",
  storageBucket: "auro-connect.firebasestorage.app",
  messagingSenderId: "913005987760",
  appId: "1:913005987760:web:57d4210ef370a817e33875",
  measurementId: "G-S4L4Z530CS",
  firestoreDatabaseId: "(default)"
};

// Admin SDK initialization
const adminAppOptions: any = {
  projectId: "auro-connect"
};

const adminApp = getApps().length === 0 
  ? initAdminApp(adminAppOptions)
  : getApp();

export const adminDb = getAdminFirestore(adminApp);
adminDb.settings({ ignoreUndefinedProperties: true });

// Client SDK initialization
export const appFirebase = initializeApp(firebaseConfig);
export const db = getFirestore(appFirebase);

// AI setup
export const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { "User-Agent": "aistudio-build" } },
});

export const MODEL = "gemini-3.1-flash-lite";

import { getAuth } from "firebase-admin/auth";

export async function verifyAuthToken(token: string): Promise<{ email: string; name?: string } | null> {
  if (!token) return null;

  // 1. Primary: Cryptographic verification via Firebase Admin SDK
  try {
    const decodedToken = await getAuth().verifyIdToken(token);
    if (decodedToken && decodedToken.email) {
      return {
        email: decodedToken.email.toLowerCase(),
        name: typeof decodedToken.name === "string" ? decodedToken.name : undefined
      };
    }
  } catch (e: any) {
    console.error("Firebase ID Token verification failed:", e.message);
  }

  return null;
}

import { isEmailBlocked } from "./blocked-users-store.js";

export async function isUserAdmin(email: string): Promise<boolean> {
  if (!email) return false;
  const emailLower = email.trim().toLowerCase();
  
  // 1. Check bootstrap administrator accounts
  if (
    emailLower === "info.experientialholidays@gmail.com" ||
    emailLower === "info.auroconnect@gmail.com"
  ) {
    return true;
  }

  // 2. Safe check for custom admins in Firestore Admin SDK
  try {
    const docSnapAdmin = await adminDb.collection("admins").doc(emailLower).get();
    if (docSnapAdmin.exists) {
      return true;
    }
  } catch (_e) {
    // Non-blocking
  }
  
  return false;
}

export async function isUserBlocked(email: string): Promise<boolean> {
  if (!email) return false;
  const emailLower = email.trim().toLowerCase();
  return await isEmailBlocked(emailLower);
}
