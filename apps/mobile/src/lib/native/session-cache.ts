import { createSessionCache } from "../session/session-cache";
import { expoSecureStorage } from "./expo-secure-storage";

export const nativeSessionCache = createSessionCache(expoSecureStorage);
