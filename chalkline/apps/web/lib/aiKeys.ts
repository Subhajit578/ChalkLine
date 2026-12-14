import axios from "axios";
import { API_URL } from "./config";
import { getToken } from "./session";

export type AiKey = {
  id: string;
  provider: string;
  providerName: string;
  label: string;
  masked: string;
  baseUrl: string | null;
  defaultModel: string | null;
  imageModel: string | null;
  isDefault: boolean;
  createdAt: string;
  lastUsedAt: string | null;
};

export const PROVIDER_CHOICES: { id: string; name: string; devOnly?: boolean }[] = [
  { id: "openai", name: "OpenAI" },
  { id: "anthropic", name: "Anthropic" },
  { id: "gemini", name: "Gemini" },
  { id: "openai-compatible", name: "OpenAI-compatible (Ollama, LiteLLM)", devOnly: true },
  { id: "mock", name: "Mock (development)", devOnly: true },
];

const auth = () => ({ headers: { Authorization: `Bearer ${getToken()}` } });

export async function listAiKeys(): Promise<AiKey[]> {
  return (await axios.get(`${API_URL}/ai/keys`, auth())).data.keys;
}

/** The key Image… spends on, as the server picks it (`resolveImageModel`): the default if it has an Images model, else the oldest that does. `keys` in the order `listAiKeys` gives. */
export const imageKeyOf = (keys: AiKey[]) => keys.find((k) => k.isDefault && k.imageModel) ?? keys.find((k) => k.imageModel);

export async function saveAiKey(body: { provider: string; label: string; apiKey: string; baseUrl?: string }) {
  return (await axios.post(`${API_URL}/ai/keys`, body, auth())).data as { key: AiKey } & KeyModels;
}

export async function updateAiKey(id: string, body: { label?: string; defaultModel?: string | null; imageModel?: string | null; isDefault?: true }) {
  return (await axios.patch(`${API_URL}/ai/keys/${id}`, body, auth())).data.key as AiKey;
}

export async function deleteAiKey(id: string) {
  await axios.delete(`${API_URL}/ai/keys/${id}`, auth());
}

/** models: those that chat; imageModels: those that make images; cannotDraw: models the capability check found can't call tools. */
export type KeyModels = { models: string[]; imageModels: string[]; cannotDraw: string[] };

export async function listKeyModels(id: string): Promise<KeyModels> {
  return (await axios.get(`${API_URL}/ai/keys/${id}/models`, auth())).data;
}
