"use client";
import React, { useEffect, useState } from "react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { errorMessage } from "@/lib/errors";
import {
  deleteAiKey,
  freeAi,
  listAiKeys,
  listKeyModels,
  PROVIDER_CHOICES,
  saveAiKey,
  updateAiKey,
  type AiKey,
  type FreeAi,
  type KeyModels,
} from "@/lib/aiKeys";
import { ConfirmDialog } from "./ConfirmDialog";

const IS_DEV = process.env.NODE_ENV === "development";
const providers = PROVIDER_CHOICES.filter((p) => IS_DEV || !p.devOnly);

/** Bring-your-own-key: add, choose and remove AI provider keys. Keys are write-only. */
export function AiKeysDialog({ onClose }: { onClose: () => void }) {
  const [keys, setKeys] = useState<AiKey[] | null>(null);
  const [models, setModels] = useState<Record<string, KeyModels>>({});
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<AiKey | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const [provider, setProvider] = useState(providers[0]!.id);
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [free, setFree] = useState<FreeAi | null>(null);

  useEffect(() => {
    listAiKeys()
      .then(setKeys)
      .catch((err) => setError(errorMessage(err, "Could not load your AI keys")));
    freeAi()
      .then(setFree)
      .catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !deleting && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, deleting]);

  const replace = (key: AiKey) => setKeys((ks) => ks?.map((k) => (k.id === key.id ? key : k)) ?? null);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      const saved = await saveAiKey({
        provider,
        label,
        apiKey,
        ...(provider === "openai-compatible" && { baseUrl }),
      });
      setKeys((ks) => [...(ks ?? []), saved.key]);
      setModels((m) => ({ ...m, [saved.key.id]: { models: saved.models, imageModels: saved.imageModels, cannotDraw: saved.cannotDraw } }));
      setAdding(false);
      setOpenId(saved.key.id);
      setLabel("");
      setApiKey("");
      setBaseUrl("");
    } catch (err) {
      setFormError(errorMessage(err, "Could not save that key"));
    } finally {
      setSaving(false);
    }
  }

  async function loadModels(key: AiKey) {
    if (models[key.id]) return;
    try {
      const list = await listKeyModels(key.id);
      setModels((m) => ({ ...m, [key.id]: list }));
    } catch (err) {
      setError(errorMessage(err, "Could not load that key's models"));
    }
  }

  function toggle(key: AiKey) {
    const opening = openId !== key.id;
    setOpenId(opening ? key.id : null);
    if (opening) loadModels(key);
  }

  async function change(key: AiKey, body: Parameters<typeof updateAiKey>[1]) {
    setError(null);
    try {
      const updated = await updateAiKey(key.id, body);
      if (body.isDefault) setKeys((ks) => ks?.map((k) => ({ ...k, isDefault: k.id === key.id })) ?? null);
      replace(updated);
    } catch (err) {
      setError(errorMessage(err, "Could not update that key"));
    }
  }

  async function remove(key: AiKey) {
    setDeleting(null);
    try {
      await deleteAiKey(key.id);
      setKeys(await listAiKeys());
    } catch (err) {
      setError(errorMessage(err, "Could not delete that key"));
    }
  }

  return (
    <div className="pu-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="ai-keys-title" className="pu-dialog pu-dialog--keys">
        <h2 id="ai-keys-title" className="pu-dialog-title">AI keys</h2>
        {keys?.length === 0 && free?.on && !free.guest && (
          <p className="pu-dialog-text">
            <strong>No key needed to start:</strong> ChalkLine&apos;s free AI gives you {free.limit} requests a day (
            {free.left} left today). It runs on free tiers that may keep what you send. A key of your own has no daily
            limit and also makes images and searches by meaning.
          </p>
        )}
        <p className="pu-dialog-text">
          ChalkLine AI runs on your own provider key, so you only pay your provider. Keys are stored encrypted and
          never shown again after you save them.
        </p>
        <p className="pu-dialog-text">
          Your default model also describes the images you add to boards, so ChalkLine AI can read them. Each image
          goes to that model's provider once.
        </p>
        <p className="pu-dialog-text">
          Searching by meaning uses your default key if it&apos;s OpenAI or Gemini, else your first one that is. It
          sends the words on boards you can open, and what you search for, to that provider.
        </p>

        {keys === null && !error && <p className="pu-dialog-text">Loading…</p>}
        {keys && keys.length > 0 && (
          <ul className="pu-keys">
            {keys.map((key) => {
              const open = openId === key.id;
              return (
                <li key={key.id} className="pu-key">
                  <button
                    type="button"
                    className="pu-key-row"
                    aria-expanded={open}
                    aria-controls={`key-${key.id}`}
                    onClick={() => toggle(key)}
                  >
                    <b>{key.label}</b>
                    {key.isDefault && <span className="pu-menu-tag">Default</span>}
                    <ChevronDown aria-hidden="true" size={16} className="pu-key-chevron" />
                  </button>
                  {open && (
                    <div id={`key-${key.id}`} className="pu-key-body">
                      <dl className="pu-key-meta">
                        <dt>Provider</dt>
                        <dd>{key.providerName}</dd>
                        <dt>Key</dt>
                        <dd>{key.masked}</dd>
                        {key.baseUrl && (
                          <>
                            <dt>Base URL</dt>
                            <dd>{key.baseUrl}</dd>
                          </>
                        )}
                        <dt>Added</dt>
                        <dd>{formatDate(key.createdAt)}</dd>
                        <dt>Last used</dt>
                        <dd>{key.lastUsedAt ? formatDate(key.lastUsedAt) : "Never"}</dd>
                      </dl>
                      <label className="pu-key-label" htmlFor={`model-${key.id}`}>
                        Model to use
                      </label>
                      <select
                        id={`model-${key.id}`}
                        className="pu-input"
                        value={key.defaultModel ?? ""}
                        onChange={(e) => change(key, { defaultModel: e.target.value || null })}
                      >
                        <option value="">{models[key.id] ? "Choose a model" : "Loading models…"}</option>
                        {(models[key.id]?.models ?? (key.defaultModel ? [key.defaultModel] : [])).map((m) => (
                          <option key={m} value={m}>
                            {models[key.id]?.cannotDraw.includes(m) ? `${m} (can't draw)` : m}
                          </option>
                        ))}
                      </select>
                      {(models[key.id]?.imageModels.length ?? 0) + (key.imageModel ? 1 : 0) > 0 && (
                        <>
                          <label className="pu-key-label" htmlFor={`image-model-${key.id}`}>
                            Model that makes images (Image… on the Draw tab)
                          </label>
                          <select
                            id={`image-model-${key.id}`}
                            className="pu-input"
                            value={key.imageModel ?? ""}
                            onChange={(e) => change(key, { imageModel: e.target.value || null })}
                          >
                            <option value="">Don&apos;t make images</option>
                            {(models[key.id]?.imageModels ?? [key.imageModel!]).map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        </>
                      )}
                      <div className="pu-key-actions">
                        {!key.isDefault && (
                          <button type="button" className="pu-btn" onClick={() => change(key, { isDefault: true })}>
                            Make default
                          </button>
                        )}
                        <button type="button" className="pu-btn pu-btn--danger" onClick={() => setDeleting(key)}>
                          <Trash2 aria-hidden="true" size={16} />
                          Delete key
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {error && <p className="pu-error-text">{error}</p>}

        {keys && (adding || keys.length === 0) ? (
          <form onSubmit={add} aria-label="Add a key">
            {keys.length > 0 && <h3 className="pu-key-label">Add another key</h3>}
            <select className="pu-input" aria-label="Provider" value={provider} onChange={(e) => setProvider(e.target.value)}>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <input
              className="pu-input"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Name, e.g. Work OpenAI"
              aria-label="Key name"
              maxLength={40}
              required
              autoFocus={keys.length > 0}
            />
            {provider === "openai-compatible" && (
              <input
                className="pu-input"
                type="url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="Base URL, e.g. http://localhost:11434/v1"
                aria-label="Base URL"
                required
              />
            )}
            <input
              className="pu-input"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Paste your API key"
              aria-label="API key"
              autoComplete="off"
              aria-invalid={formError ? true : undefined}
              required
            />
            {formError && <p className="pu-error-text">{formError}</p>}
            <div className="pu-dialog-actions">
              <button
                type="button"
                className="pu-btn"
                onClick={() => (keys.length > 0 ? (setAdding(false), setFormError(null)) : onClose())}
                disabled={saving}
              >
                {keys.length > 0 ? "Cancel" : "Done"}
              </button>
              <button type="submit" className="pu-btn pu-btn--primary" disabled={saving} aria-busy={saving || undefined}>
                {saving ? "Testing…" : "Test & save"}
              </button>
            </div>
          </form>
        ) : (
          <div className="pu-dialog-actions">
            {keys && (
              <button type="button" className="pu-btn" onClick={() => { setAdding(true); setOpenId(null); }}>
                <Plus aria-hidden="true" size={16} />
                Add another key
              </button>
            )}
            <button type="button" className="pu-btn pu-btn--primary" onClick={onClose}>
              Done
            </button>
          </div>
        )}
      </div>

      {deleting && (
        <ConfirmDialog
          title={`Delete “${deleting.label}”?`}
          message="ChalkLine forgets this key. Your provider account is not affected."
          confirmLabel="Delete key"
          onConfirm={() => remove(deleting)}
          onCancel={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
