/** Exact existing owner/device audience; shared by chat storage and its pending-input ledger. */
export interface ChatScope {
  ownerId: string;
  audienceKey: string;
}
