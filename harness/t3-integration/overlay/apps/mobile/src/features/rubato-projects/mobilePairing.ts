import Storage from "expo-sqlite/kv-store";
import { createLinkedPairing } from "./linkedPairing";

export const mobilePairing = createLinkedPairing(Storage);
