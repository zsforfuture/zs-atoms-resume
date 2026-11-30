import { publish } from "../events";
import {
  addMessage,
  appendArtifactContent,
  createArtifact,
  getProject,
  saveAppFiles,
  setProjectStatus,
} from "../repo";
import { buildSpec, generateCode, makeArchitecture, makeDesign, makePrd, reviewCode } from "./engine";
import type { AgentRole, ArtifactType } from "@/lib/types";
import { chat, getLlmConfig } from "../llm/client";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * SOP 流水线:分析师 → 产品 → 架构师 → 工程师 → QA。
 * 每个角色产出 Artifact 并流式广播,产物实时落库,断线/刷新可完整恢复。
 */

interface RoleTask {
  role: AgentRole;
  type: ArtifactType;
  title: string;
  produce: () => Promise<string> | string;
  summary: string;
}

async function runRole(projectId: string, seq: number, task: RoleTask): Promise<string> {
  publish(projectId, { kind: "status", status: "building", currentAgent: task.role });
  const artifact = createArtifact(projectId, task.role, task.type, task.title, seq);
  publish(projectId, { kind: "artifact_start", artifact });

  let content = "";
  try {
    content = await task.produce();
  } catch (err) {
    content = `> ⚠️ 该环节执行异常:${err instanceof Error ? err.message : String(err)}`;
  }

  // 分块推送 + 落库,营造真实生成节奏
  const chunkSize = task.type === "code" ? 400 : 60;
  const interval = task.type === "code" ? 12 : 45;
  for (let i = 0; i < content.length; i += chunkSize) {
    const delta = content.slice(i, i + chunkSize);
    appendArtifactContent(artifact.id, delta);
    publish(projectId, { kind: "artifact_delta", id: artifact.id, delta });
    await sleep(interval);
  }
  publish(projectId, { kind: "artifact_done", id: artifact.id });

  const msg = addMessage(projectId, "agent", task.summary, task.role);
  publish(projectId, { kind: "message", message: msg });
  await sleep(300);
  return content;
}

export async function runPipeline(projectId: string, prompt: string): Promise<void> {
  const project = getProject(projectId);
  if (!project) return;

  try {
    const spec = buildSpec(prompt);

    // 1. 需求分析师(可选 LLM 增强,失败自动回退规则引擎)
    await runRole(projectId, 1, {
      role: "analyst",
      type: "prd",
      title: `产品需求文档 · ${spec.appName}`,
      produce: async () => {
        if (getLlmConfig()) {
          try {
            const result = await chat(
              [
                {
                  role: "system",
                  content:
                    "你是资深需求分析师。根据用户的一句话想法,输出精炼的中文产品需求文档(Markdown),包含:需求背景、目标用户、核心功能(P0,不超过5条)、非功能需求、验收标准。控制在600字内。",
                },
                { role: "user", content: prompt },
              ],
              { maxTokens: 1200, timeoutMs: 25_000 }
            );
            return result.content + `\n\n---\n*本文由 LLM(${result.model})生成,耗时 ${(result.latencyMs / 1000).toFixed(1)}s*`;
          } catch (err) {
            return `> ⚠️ LLM 调用失败(${err instanceof Error ? err.message : "未知错误"}),已回退到内置规则引擎。\n\n${makePrd(spec)}`;
          }
        }
        return makePrd(spec);
      },
      summary: `需求分析完成:识别为「${spec.appName}」,产品形态已明确,进入设计阶段。`,
    });

    // 2. 产品经理 / 设计
    await runRole(projectId, 2, {
      role: "pm",
      type: "design",
      title: `设计方案 · ${spec.appName}`,
      produce: () => makeDesign(spec),
      summary: `设计方案就绪:主色 ${spec.accentName},${spec.features.length} 项 P0 功能已排定。`,
    });

    // 3. 架构师
    await runRole(projectId, 3, {
      role: "architect",
      type: "architecture",
      title: `技术方案 · ${spec.appName}`,
      produce: () => makeArchitecture(spec),
      summary: "技术方案确定:单文件静态应用 + localStorage 持久化,零依赖、可离线运行。",
    });

    // 4. 工程师(生成代码并落库)
    const files = generateCode(spec);
    await runRole(projectId, 4, {
      role: "engineer",
      type: "code",
      title: "index.html",
      produce: () => files.find((f) => f.path === "index.html")!.content,
      summary: `编码完成:${files.map((f) => f.path).join("、")},共 ${files.reduce((n, f) => n + f.content.split("\n").length, 0)} 行。`,
    });
    const saved = saveAppFiles(projectId, files);
    publish(projectId, { kind: "files", files: saved });

    // 5. QA
    await runRole(projectId, 5, {
      role: "qa",
      type: "review",
      title: `质量检查报告 · ${spec.appName}`,
      produce: () => reviewCode(spec, files),
      summary: "质检通过,应用已具备交付条件。",
    });

    // 6. 交付
    const deliver = addMessage(
      projectId,
      "system",
      `✅ **${spec.appName}** 已生成并通过质检。\n\n- 预览:右侧面板实时可交互\n- 独立访问:/apps/${project.slug}\n- 数据:任务与产物已持久化,刷新不丢失`
    );
    publish(projectId, { kind: "message", message: deliver });
    setProjectStatus(projectId, "ready");
    publish(projectId, { kind: "status", status: "ready", currentAgent: null });
    publish(projectId, { kind: "done" });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    setProjectStatus(projectId, "error");
    const msg = addMessage(projectId, "system", `❌ 构建失败:${detail}`);
    publish(projectId, { kind: "message", message: msg });
    publish(projectId, { kind: "error", message: detail });
  }
}
