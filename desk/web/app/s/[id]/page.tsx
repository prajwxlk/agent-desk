import { SessionScreen } from "@/components/session/session-screen";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SessionScreen id={id} />;
}
