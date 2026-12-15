import { MailingScreen } from "@/features/mailing/mailing-screen";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Mailing (S-20): WhatsApp templates, the wa.me queue and the send log. */
export default async function MailingPage() {
  await guardPage({ module: "mailing" });
  const data = await (await repositories()).mailing.load();
  return <MailingScreen data={data} />;
}
