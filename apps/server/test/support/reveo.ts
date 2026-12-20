import type { FakeReveoCall, FakeReveoCrm } from '../../src/adapters/reveo/fake-reveo-crm';
import type { ReveoDeal, ReveoLead, ReveoTask } from '../../src/adapters/reveo/reveo-crm';

export type FakeVazifa = ReveoTask & { ref: string | null };

export type FakeBitim = ReveoDeal & {
  notes: string[];
  tasks: FakeVazifa[];
  externalId: string | null;
  utm: ReveoLead['utm'] | null;
};

/** Deals of the fake Reveo CRM in the order they were created, with their notes, tasks, externalId and utm. */
export function bitimlar(reveo: FakeReveoCrm): FakeBitim[] {
  return reveo
    .deals()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((d) => {
      const x = reveo.inspectDeal(d.id)!;
      return { ...x.deal, notes: x.notes, tasks: x.tasks, externalId: x.externalId, utm: x.utm };
    });
}

/** Every task of the fake Reveo CRM (all deals), in the order they were created. */
export function vazifalar(reveo: FakeReveoCrm): FakeVazifa[] {
  return reveo
    .deals()
    .flatMap((d) => reveo.tasksOf(d.id))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** The leads sent (successful `POST /leads` requests), in order. */
export function leadlar(reveo: FakeReveoCrm): ReveoLead[] {
  return reveo.callsOf('createLead').map(([lead]) => lead);
}

/** Methods the background cache sync (reveo-reconcile, reveo-meta, reveo-pull) reads with on every tick. */
const SYNC_READS: ReadonlySet<string> = new Set(['getPipelines', 'getFields', 'getMembers', 'listDeals', 'listContacts']);

/** Every call except the cache sync's reads: what a flow under test asked or sent. */
export function callsBesidesSync(reveo: FakeReveoCrm): FakeReveoCall[] {
  return reveo.calls.filter((c) => !SYNC_READS.has(c.method));
}
