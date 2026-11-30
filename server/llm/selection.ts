import { getDb, now } from "../db";
import { DEFAULT_MODEL_ID, MODEL_CATALOG } from "@/lib/models";

/** 当前选中模型的持久化(服务器端,刷新/重启/多标签页一致) */

export function getSelectedModelId(): string {
  const row = getDb().prepare(`SELECT value FROM app_settings WHERE key = 'selected_model'`).get() as
    | { value: string }
    | undefined;
  const id = row?.value;
  return MODEL_CATALOG.some((m) => m.id === id) ? id! : DEFAULT_MODEL_ID;
}

export function setSelectedModelId(id: string): void {
  if (!MODEL_CATALOG.some((m) => m.id === id)) throw new Error("未知模型");
  getDb()
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ('selected_model', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(id, now());
}
