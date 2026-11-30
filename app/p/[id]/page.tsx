import { notFound } from "next/navigation";
import { getActiveRun, getProject, listAppFiles, listArtifacts, listMessages } from "@/server/repo";
import { recoverStaleRuns } from "@/server/agents/machine/runner";
import Workspace from "@/components/Workspace";

export const dynamic = "force-dynamic";

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) notFound();

  // 进程中断恢复:残留活跃任务从检查点续跑(或按人工门超时策略推进)
  await recoverStaleRuns(id);

  // node:sqlite 返回 null-prototype 对象,需转换为普通对象才能传给 Client Component
  const snapshot = JSON.parse(
    JSON.stringify({
      project,
      messages: listMessages(id),
      artifacts: listArtifacts(id),
      files: listAppFiles(id),
      activeRun: getActiveRun(id) ?? null,
    })
  );

  return (
    <Workspace
      initialProject={snapshot.project}
      initialMessages={snapshot.messages}
      initialArtifacts={snapshot.artifacts}
      initialFiles={snapshot.files}
      initialActiveRun={snapshot.activeRun}
    />
  );
}