import type { Platform } from "../domain.js";
import { facebook } from "./facebook.js";
import { instagram } from "./instagram.js";
import { tiktok } from "./tiktok.js";
import type { PlatformAdapter } from "./types.js";
import { whatsapp } from "./whatsapp.js";
import { youtube } from "./youtube.js";

export const adapters: Record<Platform, PlatformAdapter> = { instagram, facebook, youtube, tiktok, whatsapp };

export * from "./types.js";
