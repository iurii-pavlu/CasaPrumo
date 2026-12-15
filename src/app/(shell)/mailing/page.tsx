import { MailingScreen } from "@/features/mailing/mailing-screen";
import { repositories } from "@/server/repositories";

/** Mailing (S-20): WhatsApp templates, the wa.me queue and the send log. */
export default async function MailingPage() {
  const data = await (await repositories()).mailing.load();
  return <MailingScreen data={data} />;
}
