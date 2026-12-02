import { notFound } from "next/navigation";
import {
  getActiveRun,
  getProject,
  latestCheckpoint,
  listAppFiles,
  listAppVersions,
  listArtifacts,
  listEngineerTaskBatches,
  listLlmCalls,
  listMessages,
  listRuns,
  listRunSteps,
  toVersionMeta,
} from "@/server/repo";
import { recoverStaleRuns } from "@/server/agents/machine/runner";
import Workspace from "@/components/Workspace";

export const dynamic = "force-dynamic";

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) notFound();
  await recoverStaleRuns(id);

  const activeRun = getActiveRun(id) ?? null;
  const runs = listRuns(id);
  const selectedRun = activeRun ?? runs[0] ?? null;
  const snapshot = JSON.parse(JSON.stringify({
    project: getProject(id),
    messages: listMessages(id),
    artifacts: listArtifacts(id),
    files: listAppFiles(id),
    versions: listAppVersions(id).map(toVersionMeta),
    activeRun,
    runs,
    run: selectedRun,
    steps: selectedRun ? listRunSteps(selectedRun.id) : [],
    llmCalls: selectedRun ? listLlmCalls(selectedRun.id) : [],
    engineerTaskBatches: selectedRun ? listEngineerTaskBatches(selectedRun.id) : [],
    checkpoint: selectedRun ? latestCheckpoint(selectedRun.id) ?? null : null,
  }));

  return (
    <Workspace
      initialProject={snapshot.project}
      initialMessages={snapshot.messages}
      initialArtifacts={snapshot.artifacts}
      initialFiles={snapshot.files}
      initialActiveRun={snapshot.activeRun}
      initialRun={snapshot.run}
      initialRuns={snapshot.runs}
      initialSteps={snapshot.steps}
      initialLlmCalls={snapshot.llmCalls}
      initialEngineerTaskBatches={snapshot.engineerTaskBatches}
      initialCheckpoint={snapshot.checkpoint}
      initialVersions={snapshot.versions}
    />
  );
}
