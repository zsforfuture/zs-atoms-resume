import { notFound } from "next/navigation";
import { getProject, listAppFiles, listArtifacts, listMessages } from "@/server/repo";
import Workspace from "@/components/Workspace";

export const dynamic = "force-dynamic";

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) notFound();

  // node:sqlite 返回 null-prototype 对象,需转换为普通对象才能传给 Client Component
  const snapshot = JSON.parse(
    JSON.stringify({
      project,
      messages: listMessages(id),
      artifacts: listArtifacts(id),
      files: listAppFiles(id),
    })
  );

  return (
    <Workspace
      initialProject={snapshot.project}
      initialMessages={snapshot.messages}
      initialArtifacts={snapshot.artifacts}
      initialFiles={snapshot.files}
    />
  );
}
