import { IPOTEKA_MUDDATI_YIL, type Bank, type KalkulyatorResponse, type KalkulyatorSozlamalari } from '@yh/shared';
import { useEffect, useState } from 'react';
import { adminApi, errorText } from './api';
import { useDirty, type SaveState } from './controls';
import { Form, ListEditor, Section } from './Matnlar';

/** A bank row as typed: numbers stay text until saving so a half-typed «17,» is not lost. */
interface BankRow {
  id: string;
  nomi: string;
  stavka: string;
  minBoshlangichFoiz: string;
}

const toRow = (b: Bank): BankRow => ({
  id: b.id,
  nomi: b.nomi,
  stavka: String(b.stavka),
  minBoshlangichFoiz: String(b.minBoshlangichFoiz),
});

const num = (s: string) => Number(s.trim().replace(',', '.'));

/** «Xalq banki» → «xalq-banki»; unique among the rows. */
function newId(nomi: string, taken: Set<string>): string {
  const base =
    nomi
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 24) || 'bank';
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/**
 * «Matnlar va sozlamalar» → ipoteka (#12, TZ 6-b., UF-2): the banks the Mini App
 * calculator offers. Muddatli to'lov is off and the muddat fixed (2026-11-30 tuzatishlar);
 * the stored muddatli terms are sent back unchanged with `yoqilgan: false`.
 */
export function KalkulyatorForm() {
  const [muddatli, setMuddatli] = useState<KalkulyatorSozlamalari['muddatli'] | null>(null);
  const [banklar, setBanklar] = useState<BankRow[]>([]);
  const [state, setState] = useState<SaveState>({ kind: 'idle' });
  const { dirty, rebase } = useDirty(muddatli ? { muddatli, banklar } : null);

  function load(s: KalkulyatorSozlamalari) {
    setMuddatli(s.muddatli);
    setBanklar(s.banklar.map(toRow));
  }

  useEffect(() => {
    adminApi<KalkulyatorResponse>('GET', '/kalkulyator').then(
      (r) => load(r.sozlama),
      (e) => setState({ kind: 'error', text: errorText(e) }),
    );
  }, []);

  if (!muddatli) return state.kind === 'error' ? <p className="error">{state.text}</p> : null;

  const touch = () => setState((s) => (s.kind === 'saved' ? { kind: 'idle' } : s));

  async function submit() {
    if (!muddatli) return;
    const taken = new Set<string>();
    const out: Bank[] = banklar.map((b) => {
      const id = b.id || newId(b.nomi, taken);
      taken.add(id);
      return {
        id,
        nomi: b.nomi.trim(),
        stavka: num(b.stavka),
        minBoshlangichFoiz: num(b.minBoshlangichFoiz),
        muddatlarYil: [IPOTEKA_MUDDATI_YIL],
      };
    });
    setState({ kind: 'saving' });
    try {
      const r = await adminApi<KalkulyatorResponse>('PUT', '/kalkulyator', {
        muddatli: { ...muddatli, yoqilgan: false },
        banklar: out,
      });
      load(r.sozlama);
      rebase();
      setState({ kind: 'saved' });
    } catch (e) {
      setState({
        kind: 'error',
        text: `${errorText(e)}. Tekshiring: stavka 0–100%.`,
      });
    }
  }

  return (
    <Form state={state} dirty={dirty} onSubmit={submit}>
      <Section
        title="Ipoteka banklari"
        hint={`Faqat ipoteka, muddati ${IPOTEKA_MUDDATI_YIL} yil. Mini App'da shu tartibda chiqadi — birinchisi tanlangan holda ochiladi. Mijoz stavkani qo'lda ham kiritishi mumkin.`}
      >
        <ListEditor
          items={banklar}
          onChange={(b) => {
            touch();
            setBanklar(b);
          }}
          max={20}
          min={1}
          blank={() => ({ id: '', nomi: '', stavka: '', minBoshlangichFoiz: '' })}
          addLabel="Bank qo'shish"
          numbered
        >
          {(b, set) => (
            <div className="row">
              <label className="field grow">
                <span>Hamkor bank</span>
                <input required maxLength={60} value={b.nomi} onChange={(e) => set({ ...b, nomi: e.target.value })} />
              </label>
              <label className="field">
                <span>Boshl. to'lov min, %</span>
                <input
                  required
                  className="tabular"
                  inputMode="decimal"
                  placeholder="25"
                  value={b.minBoshlangichFoiz}
                  onChange={(e) => set({ ...b, minBoshlangichFoiz: e.target.value })}
                />
              </label>
              <label className="field">
                <span>Stavka, % yillik</span>
                <input
                  required
                  className="tabular"
                  inputMode="decimal"
                  placeholder="18"
                  value={b.stavka}
                  onChange={(e) => set({ ...b, stavka: e.target.value })}
                />
              </label>
            </div>
          )}
        </ListEditor>
      </Section>
    </Form>
  );
}
