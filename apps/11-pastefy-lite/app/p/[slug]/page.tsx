import PasteView from "../../paste-view";

// Dynamic route so a shared link opens the paste itself. The slug is passed
// through rather than read from window, which keeps this a server component.
export default async function Page({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <PasteView slug={slug} />;
}