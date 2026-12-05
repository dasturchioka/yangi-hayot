import type { FakeReveoCrm } from '../../src/adapters/reveo/fake-reveo-crm';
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
