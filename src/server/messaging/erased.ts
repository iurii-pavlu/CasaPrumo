/**
 * What a `message_queue` row keeps once its client is erased (LGPD, C-27): no
 * words and no phone. The database writes it itself, in the transaction that
 * sets `clients.deleted_at` (trigger `clients_erase_messages`, migration
 * 0042), so no way of erasing a client can forget the messages.
 */
export const ERASED_MESSAGE = { text: "—", waLink: "https://wa.me/" } as const;
