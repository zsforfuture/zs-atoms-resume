import { getDb, now, uid } from "../db";
import type { LlmProvider, ProviderKind, SafeProvider } from "./providers";
import { toSafeProvider } from "./providers";

/** Provider 存取:API Key 仅在服务端使用,所有对外出口都经 toSafeProvider 脱敏 */

export function listProviders(): LlmProvider[] {
  return getDb()
    .prepare(`SELECT * FROM llm_providers ORDER BY is_active DESC, created_at ASC`)
    .all() as unknown as LlmProvider[];
}

export function listSafeProviders(): SafeProvider[] {
  return listProviders().map(toSafeProvider);
}

export function getProvider(id: string): LlmProvider | undefined {
  return getDb().prepare(`SELECT * FROM llm_providers WHERE id = ?`).get(id) as LlmProvider | undefined;
}

export function getActiveProvider(): LlmProvider | undefined {
  return getDb().prepare(`SELECT * FROM llm_providers WHERE is_active = 1 LIMIT 1`).get() as LlmProvider | undefined;
}

export function createProvider(input: {
  name: string;
  kind: ProviderKind;
  base_url: string;
  api_key: string;
  model: string;
}): SafeProvider {
  const db = getDb();
  const id = uid();
  const ts = now();
  // 首个配置自动设为当前启用
  const shouldActivate = !getActiveProvider() ? 1 : 0;
  db.prepare(
    `INSERT INTO llm_providers (id, name, kind, base_url, api_key, model, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, input.name, input.kind, input.base_url, input.api_key, input.model, shouldActivate, ts, ts);
  return toSafeProvider(getProvider(id)!);
}

export function updateProvider(
  id: string,
  input: Partial<{ name: string; kind: ProviderKind; base_url: string; api_key: string; model: string }>
): SafeProvider | undefined {
  const existing = getProvider(id);
  if (!existing) return undefined;
  const merged = {
    name: input.name ?? existing.name,
    kind: input.kind ?? existing.kind,
    base_url: input.base_url ?? existing.base_url,
    // api_key 传空字符串表示不修改,避免脱敏值回写覆盖真 Key
    api_key: input.api_key ? input.api_key : existing.api_key,
    model: input.model ?? existing.model,
  };
  getDb()
    .prepare(`UPDATE llm_providers SET name = ?, kind = ?, base_url = ?, api_key = ?, model = ?, updated_at = ? WHERE id = ?`)
    .run(merged.name, merged.kind, merged.base_url, merged.api_key, merged.model, now(), id);
  return toSafeProvider(getProvider(id)!);
}

export function deleteProvider(id: string): boolean {
  const result = getDb().prepare(`DELETE FROM llm_providers WHERE id = ?`).run(id);
  return result.changes > 0;
}

export function activateProvider(id: string): boolean {
  const db = getDb();
  if (!getProvider(id)) return false;
  db.exec(`UPDATE llm_providers SET is_active = 0`);
  db.prepare(`UPDATE llm_providers SET is_active = 1, updated_at = ? WHERE id = ?`).run(now(), id);
  return true;
}

export function recordTestResult(id: string, ok: boolean, detail: string) {
  getDb()
    .prepare(`UPDATE llm_providers SET last_test_at = ?, last_test_ok = ?, last_test_detail = ? WHERE id = ?`)
    .run(now(), ok ? 1 : 0, detail.slice(0, 500), id);
}
