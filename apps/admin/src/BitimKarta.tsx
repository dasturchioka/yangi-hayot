import type {
  AdminBitimAuditDto,
  AdminBitimFieldDto,
  AdminBitimKartaDto,
  AdminBitimKartaResponse,
  AdminBitimKontaktPatch,
  AdminBitimMijozDto,
  AdminBitimMuharrirMeta,
  AdminBitimPatch,
  AdminBitimRequiredFieldsDetails,
  AdminBitimSaqlandiResponse,
  AdminBitimVazifaBody,
  AdminBitimVazifaResponse,
  AdminBitimXato,
} from '@yh/shared';
import { DatePicker } from '@yh/ui/date';
import { Select } from '@yh/ui/select';
import { useCallback, useEffect, useRef, useState } from 'react';
import { adminApi, ApiError } from './api';
import { Checkbox, SaveBar, type SaveState } from './controls';
import { bugunSana, formatPhone, parseNumber, qachon, summa } from './format';
import { Icon } from './icons';
import { Modal, ModalForm } from './Modal';

// ── Errors ────────────────────────────────────────────────────────────────

/** A failed Bitim request: Reveo CRM's (or our) code, its details, the deal as it is now after a 409. */
export interface BitimXatosi {
  status: number;
  code: string;
  details?: unknown;
  currentDeal?: AdminBitimKartaDto;
}

export function bitimXatosi(e: unknown): BitimXatosi | null {
  if (!(e instanceof ApiError)) return null;
  const b = (e.body ?? {}) as Partial<AdminBitimXato>;
  return {
    status: e.status,
    code: typeof b.code === 'string' ? b.code : `http_${e.status}`,
    details: b.details,
    currentDeal: b.currentDeal,
  };
}

/** Reveo CRM's codes (docs/reveo-crm-api.md «Xato kodlari») and ours, in Uzbek. */
const XATO_MATNLARI: Record<string, string> = {
  // ours
  bad_request: "Ma'lumot noto'g'ri to'ldirilgan",
  reveo_auth: "Reveo kaliti ishlamayapti. Administratorlarga xabar yuborildi, kalit tuzatilgach qayta urinib ko'ring",
  reveo_unavailable: "Reveo CRM javob bermayapti. Birozdan keyin qayta urinib ko'ring",
  reveo_rate_limited: "Reveo CRM'ga so'rovlar juda ko'p bo'ldi. Bir daqiqadan keyin qayta urinib ko'ring",
  no_contact: "Bitimning kontakti yo'q",
  // Bitim
  deal_not_found: "Bitim Reveo CRM'da topilmadi: o'chirilgan yoki boshqa Bitimga birlashtirilgan",
  deal_rejected: "Bitim Reveo CRM'da rad etilgan, uni o'zgartirib bo'lmaydi",
  contact_not_found: "Kontakt Reveo CRM'da topilmadi",
  stage_not_found: "Bunday bosqich Reveo CRM'da yo'q. Sahifani yangilang",
  stage_required: 'Bosqichni tanlang',
  stage_mismatch: "Bitim boshqa bosqichga o'tgan",
  nothing_to_change: "O'zgartiradigan narsa yo'q",
  lost_reason_required: "Yo'qotish sababini tanlang yoki yozing (2–200 belgi)",
  required_fields: "Bosqichning majburiy field'lari to'ldirilmagan",
  bad_fields: "Field qiymatlari noto'g'ri yuborildi",
  bad_assignee: "Mas'ul noto'g'ri tanlangan",
  assignee_not_in_team: "Bu xodim Reveo CRM jamoasida yo'q yoki faol emas",
  title_required: 'Bitim nomini yozing (bir qator, 200 belgigacha)',
  bad_amount: "Summa noto'g'ri: 0 yoki undan katta son yozing",
  bad_currency: "Valyuta UZS yoki USD bo'lishi kerak",
  // contact
  bad_name: "Kontakt ismi noto'g'ri",
  bad_phones: "Telefonlar ro'yxati noto'g'ri: ko'pi bilan 10 ta raqam",
  bad_phone: "Telefon raqami noto'g'ri: +998 90 123 45 67 ko'rinishida yozing",
  // task
  task_empty: 'Vazifa matnini yozing',
  task_too_long: 'Vazifa matni juda uzun',
  bad_task_type: "Bunday vazifa turi Reveo CRM'da yo'q",
  bad_due_at: "Vazifa muddati noto'g'ri",
  bad_ref: "Vazifa havolasi noto'g'ri",
};

/** Uzbek text for a failed Bitim request; an unknown code is shown as it came. */
export function xatoMatni(e: unknown): string {
  const x = bitimXatosi(e);
  if (!x) return 'Server bilan aloqa yo‘q';
  if (x.status === 401) return 'Sessiya tugadi, qayta kiring';
  if (x.status === 403) return "Bu amal uchun ruxsat yo'q";
  return kodMatni(x.code);
}

function kodMatni(code: string): string {
  const known = XATO_MATNLARI[code];
  if (known) return known;
  const unknownField = /^unknown_field:(.+)$/.exec(code);
  if (unknownField) return `Reveo CRM'da bunday field yo'q: ${unknownField[1]}. Sahifani yangilang`;
  const fieldError = /^([a-z_]+):(.+)$/.exec(code);
  if (fieldError) return `«${fieldError[2]}» field'ining qiymati noto'g'ri (${fieldError[1]})`;
  const http = /^http_(\d+)$/.exec(code);
  if (http) return `Xato (${http[1]})`;
  return code;
}

// ── Field values ──────────────────────────────────────────────────────────

/** Nothing there: Reveo CRM treats these as an empty field. */
export function bosh(v: unknown): boolean {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

const same = (a: unknown, b: unknown) => JSON.stringify(bosh(a) ? null : a) === JSON.stringify(bosh(b) ? null : b);

const LIST_TYPES = new Set(['list', 'select', 'multilist', 'multiselect']);
const MULTI_TYPES = new Set(['multilist', 'multiselect']);
const NUMBER_TYPES = new Set(['number', 'numeric', 'integer', 'decimal']);
const DATETIME_TYPES = new Set(['datetime', 'date_time']);
const MONEY_TYPES = new Set(['money', 'price']);
const CHECKBOX_TYPES = new Set(['checkbox', 'boolean', 'bool']);

/**
 * A list is edited as several choices when Reveo CRM keeps it as an array (or
 * its type says so), else as one choice sent as a string.
 */
function isMulti(field: AdminBitimFieldDto, saved: unknown): boolean {
  return MULTI_TYPES.has(field.type) || Array.isArray(saved);
}

/** A field value for people: «Navoiy, Toshkent», «12.12.2026», «450 000 000 so'm», «Ha». */
function korinish(field: AdminBitimFieldDto | undefined, v: unknown): string {
  if (bosh(v)) return '—';
  if (Array.isArray(v)) return v.map(String).join(', ');
  if (v === true) return 'Ha';
  if (typeof v === 'object' && v !== null && 'amount' in v) {
    const m = v as { amount: number | null; currency?: string | null };
    return summa(m.amount === null ? null : Number(m.amount), m.currency ?? null);
  }
  if (typeof v === 'string' && field && DATETIME_TYPES.has(field.type)) return qachon(v);
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return `${v.slice(8, 10)}.${v.slice(5, 7)}.${v.slice(0, 4)}`;
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** ISO → `YYYY-MM-DDTHH:mm` for <input type="datetime-local"> (the browser's time zone). */
function isoToLocal(iso: unknown): string {
  if (typeof iso !== 'string') return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function localToIso(local: string): string | null {
  if (!local) return null;
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** A control for one Reveo CRM field, by its type. Emits the value as Reveo CRM keeps it; null = cleared. */
function FieldInput({
  field,
  value,
  multi,
  onChange,
}: {
  field: AdminBitimFieldDto;
  value: unknown;
  multi: boolean;
  onChange: (v: unknown) => void;
}) {
  const label = field.name;
  if (LIST_TYPES.has(field.type)) {
    const chosen = Array.isArray(value) ? value.map(String) : bosh(value) ? [] : [String(value)];
    const options = [...(field.options ?? [])];
    for (const c of chosen) if (!options.includes(c)) options.push(c);
    if (multi) {
      return (
        <div className="bitim-multi" role="group" aria-label={label}>
          {options.map((o) => (
            <Checkbox
              key={o}
              checked={chosen.includes(o)}
              onChange={(e) => {
                const next = e.target.checked ? [...chosen, o] : chosen.filter((x) => x !== o);
                onChange(next.length === 0 ? null : options.filter((x) => next.includes(x)));
              }}
            >
              {o}
            </Checkbox>
          ))}
          {options.length === 0 && <span className="muted small">Variantlar yo'q</span>}
        </div>
      );
    }
    return (
      <Select<string>
        aria-label={label}
        value={chosen[0] ?? null}
        placeholder="Tanlanmagan"
        options={options.map((o) => ({ value: o, label: o }))}
        onChange={(v) => onChange(v)}
      />
    );
  }
  if (field.type === 'date') {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? (
      <DatePicker aria-label={label} value={value} onChange={onChange} />
    ) : (
      <button type="button" className="bitim-bosh-tugma" onClick={() => onChange(bugunSana())}>
        Sana qo'yish
      </button>
    );
  }
  if (DATETIME_TYPES.has(field.type)) {
    return (
      <input
        type="datetime-local"
        aria-label={label}
        value={isoToLocal(value)}
        onChange={(e) => onChange(localToIso(e.target.value))}
      />
    );
  }
  if (CHECKBOX_TYPES.has(field.type)) {
    return (
      <Checkbox aria-label={label} checked={value === true} onChange={(e) => onChange(e.target.checked ? true : null)}>
        Ha
      </Checkbox>
    );
  }
  if (MONEY_TYPES.has(field.type)) {
    const m = (typeof value === 'object' && value !== null ? value : {}) as { amount?: unknown; currency?: unknown };
    const currency = typeof m.currency === 'string' ? m.currency : 'UZS';
    return (
      <div className="bitim-pul">
        <SonInput
          label={label}
          value={m.amount}
          onChange={(amount) => onChange(amount === null ? null : { amount, currency })}
        />
        <Select<string>
          aria-label={`${label}: valyuta`}
          value={currency}
          options={VALYUTALAR}
          onChange={(c) => onChange(bosh(m.amount) ? null : { amount: m.amount, currency: c })}
        />
      </div>
    );
  }
  if (NUMBER_TYPES.has(field.type)) {
    return <SonInput label={label} value={value} onChange={onChange} />;
  }
  if (value !== null && value !== undefined && typeof value === 'object') {
    // A shape this panel does not know: shown, can only be cleared.
    return <code className="bitim-json">{JSON.stringify(value)}</code>;
  }
  return (
    <input
      aria-label={label}
      value={value === null || value === undefined ? '' : String(value)}
      maxLength={5000}
      onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
    />
  );
}

const VALYUTALAR = [
  { value: 'UZS', label: "UZS (so'm)" },
  { value: 'USD', label: 'USD' },
];

/** A number typed with spaces («450 000 000»); emits a number, null when empty, the text itself when it is not a number (Reveo CRM names the error). */
function SonInput({ label, value, onChange }: { label: string; value: unknown; onChange: (v: unknown) => void }) {
  const [text, setText] = useState(() => (bosh(value) ? '' : String(value)));
  // «Tozalash» from outside empties the box too.
  useEffect(() => {
    if (bosh(value)) setText('');
  }, [value]);
  return (
    <input
      inputMode="decimal"
      aria-label={label}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const n = parseNumber(e.target.value);
        onChange(n === null ? null : Number.isNaN(n) ? e.target.value : n);
      }}
    />
  );
}

/** A labelled field control with «Tozalash» while it has a value. */
function FieldQator({
  field,
  value,
  multi,
  majburiy,
  onChange,
}: {
  field: AdminBitimFieldDto;
  value: unknown;
  multi: boolean;
  majburiy?: boolean;
  onChange: (v: unknown) => void;
}) {
  return (
    <div className="field bitim-field">
      <span className="bitim-field-head">
        <span>
          {field.name}
          {majburiy && <span className="bitim-majburiy"> · majburiy</span>}
        </span>
        {!bosh(value) && (
          <button type="button" className="link-button bitim-tozala" onClick={() => onChange(null)}>
            Tozalash
          </button>
        )}
      </span>
      <FieldInput field={field} value={value} multi={multi} onChange={onChange} />
    </div>
  );
}

// ── Card ──────────────────────────────────────────────────────────────────

export interface SaqlashNatijasi {
  ok: boolean;
  /** A 409 was answered: the «baribir saqlaysizmi?» dialog took over. */
  konflikt?: boolean;
  xato?: BitimXatosi | null;
  matn?: string;
}

type Saqla = (body: AdminBitimPatch) => Promise<SaqlashNatijasi>;

/** What the stage dialog opens with: a stage already chosen (after a 409 / required_fields) and Reveo CRM's list. */
interface BosqichBoshi {
  stageId?: string;
  lostReason?: string;
  fields?: Record<string, unknown>;
  talab?: AdminBitimRequiredFieldsDetails;
}

/**
 * Bitim kartochkasi (#35): every field, tags, source, inbox, the linked Mijoz
 * and their Arizalar; stage, fields, assignee, title and amount are edited here,
 * the contact and a new task too (#36). Each save goes to Reveo CRM first; the card then shows what Reveo CRM
 * answered. A 409 opens «Bitim boshqa bosqichga o'tgan» and resends with the
 * new stage when confirmed; `required_fields` opens the stage dialog with them.
 */
export function BitimKartochka({ id, onBitim }: { id: string; onBitim?: (b: AdminBitimKartaDto) => void }) {
  const [data, setData] = useState<AdminBitimKartaResponse | null>(null);
  const [loadError, setLoadError] = useState('');
  const [bosqichOchiq, setBosqichOchiq] = useState(false);
  const [bosqichBoshi, setBosqichBoshi] = useState<BosqichBoshi>({});
  const [konflikt, setKonflikt] = useState<{ body: AdminBitimPatch; deal: AdminBitimKartaDto } | null>(null);
  const [konfliktOchiq, setKonfliktOchiq] = useState(false);
  const [saqlandi, setSaqlandi] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const my = ++seq.current;
    try {
      const r = await adminApi<AdminBitimKartaResponse>('GET', `/bitimlar/${encodeURIComponent(id)}`);
      if (my !== seq.current) return;
      setData(r);
      setLoadError('');
    } catch (e) {
      if (my === seq.current) setLoadError(xatoMatni(e));
    }
  }, [id]);

  useEffect(() => {
    setData(null);
    setLoadError('');
    void load();
  }, [load]);

  useEffect(() => {
    if (!saqlandi) return;
    const h = setTimeout(() => setSaqlandi(false), 4000);
    return () => clearTimeout(h);
  }, [saqlandi]);

  const setBitim = (bitim: AdminBitimKartaDto) => setData((d) => d && { ...d, bitim });

  // The list kept under the card shows what the card shows.
  const shown = data?.bitim;
  useEffect(() => {
    if (shown) onBitim?.(shown);
  }, [shown, onBitim]);

  const saqla: Saqla = useCallback(
    async (body) => {
      try {
        const r = await adminApi<AdminBitimSaqlandiResponse>('PATCH', `/bitimlar/${encodeURIComponent(id)}`, body);
        setBitim(r.bitim);
        setSaqlandi(true);
        void load(); // the audit line
        return { ok: true };
      } catch (e) {
        const x = bitimXatosi(e);
        if (x?.code === 'stage_mismatch' && x.currentDeal) {
          setBitim(x.currentDeal);
          setKonflikt({ body, deal: x.currentDeal });
          setKonfliktOchiq(true);
          void load();
          return { ok: false, konflikt: true };
        }
        void load();
        return { ok: false, xato: x, matn: xatoMatni(e) };
      }
    },
    [id, load],
  );

  function bosqichniOch(boshi: BosqichBoshi = {}) {
    setBosqichBoshi(boshi);
    setBosqichOchiq(true);
  }

  if (!data) {
    return (
      <section className="card stack">
        <OrqagaHavola />
        {loadError ? <p className="error">{loadError}</p> : <p className="muted">Yuklanmoqda…</p>}
      </section>
    );
  }

  const { bitim, meta } = data;
  const pipeline = meta.pipelines.find((p) => p.id === bitim.pipeline.id);
  return (
    <div className="stack wide bitim-karta">
      <OrqagaHavola />
      <header className="bitim-head">
        <div className="stack bitim-head-text">
          <h1 className="h2">{bitim.title || 'Nomsiz'}</h1>
          <p className="bitim-head-meta">
            <span className="muted">{bitim.pipeline.name ?? bitim.pipeline.id}</span>
            <span aria-hidden="true" className="muted">
              ·
            </span>
            <span className={`bitim-stage ${bitim.stage.kind}`}>{bitim.stage.name ?? bitim.stage.id}</span>
            {bitim.inbox && <span className="badge kiruvchi">Kiruvchi</span>}
            {bitim.botdan && <span className="badge botdan">Botdan</span>}
          </p>
          {bitim.stage.kind === 'lost' && bitim.lostReason && (
            <p className="muted small">Yo'qotish sababi: {bitim.lostReason}</p>
          )}
        </div>
        <div className="bitim-head-actions">
          {saqlandi && (
            <span className="bitim-saqlandi" role="status">
              <Icon name="check" size={16} /> Reveo CRM'da saqlandi
            </span>
          )}
          <button type="button" className="primary" onClick={() => bosqichniOch()}>
            Bosqichni o'zgartirish
          </button>
        </div>
      </header>
      {loadError && <p className="error">{loadError}</p>}

      <div className="bitim-karta-grid">
        <div className="stack bitim-ustun">
          <AsosiyForm key={`a${bitim.updatedAt}`} bitim={bitim} meta={meta} saqla={saqla} />
          <FieldlarForm key={`f${bitim.updatedAt}`} bitim={bitim} meta={meta} saqla={saqla} />
        </div>
        <div className="stack bitim-ustun">
          <KontaktKarta bitimId={bitim.id} contact={bitim.contact} onBitim={setBitim} onUrinish={() => void load()} />
          <VazifaForm
            key={`v${bitim.assignee?.id ?? ''}`}
            bitim={bitim}
            meta={meta}
            onUrinish={() => void load()}
          />
          <MalumotKarta bitim={bitim} pipelineName={pipeline?.name ?? null} />
          <MijozlarKarta mijozlar={data.mijozlar} />
          <TarixKarta tarix={data.tarix} />
        </div>
      </div>

      <Modal
        open={bosqichOchiq}
        onClose={() => setBosqichOchiq(false)}
        title="Bosqichni o'zgartirish"
        description={`Hozir: ${bitim.pipeline.name ?? bitim.pipeline.id} · ${bitim.stage.name ?? bitim.stage.id}`}
        size="lg"
      >
        <BosqichForm bitim={bitim} meta={meta} boshi={bosqichBoshi} saqla={saqla} onDone={() => setBosqichOchiq(false)} />
      </Modal>

      <Modal open={konfliktOchiq} onClose={() => setKonfliktOchiq(false)} title="Bitim boshqa bosqichga o'tgan">
        {konflikt && (
          <KonfliktForm
            konflikt={konflikt}
            meta={meta}
            saqla={saqla}
            onDone={() => setKonfliktOchiq(false)}
            onRequired={(boshi) => {
              setKonfliktOchiq(false);
              bosqichniOch(boshi);
            }}
          />
        )}
      </Modal>
    </div>
  );
}

function OrqagaHavola() {
  return (
    <a href="#/bitimlar" className="muted small bitim-orqaga">
      ← Bitimlar
    </a>
  );
}

/** Which keys of an edit, in words: «bosqich, field'lar, nom». */
function ozgarishlar(request: unknown): string {
  const NOMLAR: Record<string, string> = {
    stageId: 'bosqich',
    lostReason: "yo'qotish sababi",
    fields: "field'lar",
    assigneeId: "mas'ul",
    title: 'nom',
    amount: 'summa',
    currency: 'valyuta',
    name: 'ism',
    phones: 'telefonlar',
    text: 'matn',
    dueAt: 'muddat',
  };
  if (typeof request !== 'object' || request === null) return '';
  return Object.keys(request)
    .filter((k) => k in NOMLAR)
    .map((k) => NOMLAR[k])
    .join(', ');
}

// ── Title, amount, assignee ───────────────────────────────────────────────

const MASUL_YOQ = '';

/** Assignee choices: Reveo CRM members (inactive marked), plus the deal's assignee if the meta does not know them yet. */
function xodimlar(meta: AdminBitimMuharrirMeta, bitim: AdminBitimKartaDto): { value: string; label: string }[] {
  const members = meta.members.map((m) => ({ value: m.id, label: m.active ? m.name : `${m.name} (nofaol)` }));
  if (bitim.assignee && !members.some((m) => m.value === bitim.assignee!.id)) {
    members.push({ value: bitim.assignee.id, label: bitim.assignee.name ?? bitim.assignee.id });
  }
  return members;
}

function AsosiyForm({ bitim, meta, saqla }: { bitim: AdminBitimKartaDto; meta: AdminBitimMuharrirMeta; saqla: Saqla }) {
  const [title, setTitle] = useState(bitim.title);
  const [amount, setAmount] = useState(bitim.amount === null ? '' : String(bitim.amount));
  const [currency, setCurrency] = useState(bitim.currency ?? 'UZS');
  const [assignee, setAssignee] = useState(bitim.assignee?.id ?? MASUL_YOQ);
  const [state, setState] = useState<SaveState>({ kind: 'idle' });

  const parsed = parseNumber(amount);
  const body: AdminBitimPatch = {};
  if (title.trim() !== bitim.title) body.title = title.trim();
  if (parsed !== bitim.amount && !(Number.isNaN(parsed) && amount !== '')) body.amount = parsed;
  if (currency !== (bitim.currency ?? 'UZS') && (parsed ?? bitim.amount) !== null) body.currency = currency;
  if (assignee !== (bitim.assignee?.id ?? MASUL_YOQ)) body.assigneeId = assignee === MASUL_YOQ ? null : assignee;
  const dirty = Object.keys(body).length > 0 || (Number.isNaN(parsed) && amount !== '');
  const members = xodimlar(meta, bitim);

  async function submit() {
    if (Number.isNaN(parsed)) {
      setState({ kind: 'error', text: "Summa son bo'lishi kerak" });
      return;
    }
    setState({ kind: 'saving' });
    const r = await saqla(body);
    // On success the card remounts this form with Reveo CRM's answer.
    if (!r.ok) setState(r.konflikt ? { kind: 'idle' } : { kind: 'error', text: r.matn ?? 'Saqlanmadi' });
  }

  return (
    <form
      className="card stack"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 className="title">Bitim</h2>
      <label className="field">
        <span>Nom</span>
        <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="bitim-pul">
        <label className="field">
          <span>Summa</span>
          <input inputMode="decimal" value={amount} placeholder="—" onChange={(e) => setAmount(e.target.value)} />
        </label>
        <Select<string> label="Valyuta" value={currency} options={VALYUTALAR} onChange={setCurrency} />
      </div>
      <Select<string>
        label="Mas'ul"
        value={assignee}
        options={[{ value: MASUL_YOQ, label: "Mas'ul yo'q" }, ...members]}
        onChange={setAssignee}
      />
      <SaveBar state={state} dirty={dirty} />
    </form>
  );
}

// ── Fields ────────────────────────────────────────────────────────────────

function FieldlarForm({ bitim, meta, saqla }: { bitim: AdminBitimKartaDto; meta: AdminBitimMuharrirMeta; saqla: Saqla }) {
  const fields = meta.fields.filter((f) => f.entity === 'deal');
  const [qiymatlar, setQiymatlar] = useState<Record<string, unknown>>(() => ({ ...bitim.fields }));
  const [state, setState] = useState<SaveState>({ kind: 'idle' });
  const known = new Set(fields.map((f) => f.id));
  const begona = Object.keys(bitim.fields).filter((k) => !known.has(k));
  const changed = fields.filter((f) => !same(qiymatlar[f.id], bitim.fields[f.id]));

  async function submit() {
    setState({ kind: 'saving' });
    const r = await saqla({
      fields: Object.fromEntries(changed.map((f) => [f.id, bosh(qiymatlar[f.id]) ? null : qiymatlar[f.id]])),
    });
    if (!r.ok) setState(r.konflikt ? { kind: 'idle' } : { kind: 'error', text: r.matn ?? 'Saqlanmadi' });
  }

  // Reveo CRM's order, grouped by its field groups (ungrouped first).
  const groups: Array<[string | null, AdminBitimFieldDto[]]> = [];
  for (const f of fields) {
    const g = groups.find(([name]) => name === f.groupName);
    if (g) g[1].push(f);
    else groups.push([f.groupName, [f]]);
  }

  return (
    <form
      className="card stack"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 className="title">Field'lar</h2>
      {fields.length === 0 && <p className="muted">Reveo CRM'da Bitim field'lari yo'q</p>}
      {groups.map(([name, list]) => (
        <fieldset key={name ?? ''} className="bitim-fieldset">
          {name && <legend>{name}</legend>}
          {list.map((f) => (
            <FieldQator
              key={f.id}
              field={f}
              value={qiymatlar[f.id]}
              multi={isMulti(f, bitim.fields[f.id])}
              onChange={(v) => setQiymatlar((q) => ({ ...q, [f.id]: v }))}
            />
          ))}
        </fieldset>
      ))}
      {begona.length > 0 && (
        <div className="stack">
          <p className="muted small">Reveo CRM sozlamalarida topilmagan field'lar (faqat ko'rinadi):</p>
          {begona.map((k) => (
            <p key={k} className="small">
              <code>{k}</code>: {korinish(undefined, bitim.fields[k])}
            </p>
          ))}
        </div>
      )}
      {fields.length > 0 && <SaveBar state={state} dirty={changed.length > 0} />}
    </form>
  );
}

// ── Stage dialog ──────────────────────────────────────────────────────────

const BOSHQA_SABAB = '\u0000boshqa';

function BosqichForm({
  bitim,
  meta,
  boshi,
  saqla,
  onDone,
}: {
  bitim: AdminBitimKartaDto;
  meta: AdminBitimMuharrirMeta;
  boshi: BosqichBoshi;
  saqla: Saqla;
  onDone: () => void;
}) {
  const boshPipeline =
    (boshi.stageId && meta.pipelines.find((p) => p.stages.some((s) => s.id === boshi.stageId))?.id) || bitim.pipeline.id;
  const [pipelineId, setPipelineId] = useState(boshPipeline);
  const [stageId, setStageId] = useState<string | null>(boshi.stageId ?? null);
  const boshPipelineReasons = meta.pipelines.find((p) => p.id === boshPipeline)?.lostReasons ?? [];
  const [sabab, setSabab] = useState<string | null>(
    boshi.lostReason === undefined ? null : boshPipelineReasons.includes(boshi.lostReason) ? boshi.lostReason : BOSHQA_SABAB,
  );
  const [sababMatn, setSababMatn] = useState(
    boshi.lostReason !== undefined && !boshPipelineReasons.includes(boshi.lostReason) ? boshi.lostReason : '',
  );
  const [qiymatlar, setQiymatlar] = useState<Record<string, unknown>>(boshi.fields ?? {});
  const [talab, setTalab] = useState<AdminBitimRequiredFieldsDetails | null>(boshi.talab ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(boshi.talab ? "Reveo CRM bu bosqich uchun quyidagi field'larni so'rayapti" : '');

  const pipeline = meta.pipelines.find((p) => p.id === pipelineId);
  const stage = pipeline?.stages.find((s) => s.id === stageId);
  const lost = stage?.kind === 'lost';
  const reasons = pipeline?.lostReasons ?? [];
  const serverdan = talab && talab.stageId === stageId ? talab.fields : [];

  // Empty required deal fields of the target stage (pre-check), plus what Reveo CRM itself named.
  const majburiy: AdminBitimFieldDto[] = stageId
    ? meta.fields.filter(
        (f) =>
          f.entity === 'deal' &&
          ((f.requiredStageIds.includes(stageId) && bosh(bitim.fields[f.id])) || serverdan.some((x) => x.id === f.id)),
      )
    : [];
  for (const x of serverdan) {
    if (x.entity === 'deal' && !majburiy.some((f) => f.id === x.id)) {
      majburiy.push({ ...x, options: null, entity: 'deal', requiredStageIds: [], groupName: null });
    }
  }
  const kontaktMajburiy = serverdan.filter((x) => x.entity === 'contact');

  async function submit() {
    if (!stageId || !stage) return setError('Bosqichni tanlang');
    if (stageId === bitim.stage.id && pipelineId === bitim.pipeline.id) return setError('Bitim allaqachon shu bosqichda');
    const lostReason = sabab === BOSHQA_SABAB ? sababMatn.trim() : (sabab ?? '');
    if (lost && (lostReason.length < 2 || lostReason.length > 200)) {
      return setError("Yo'qotish sababini tanlang yoki yozing (2–200 belgi)");
    }
    const bosh_ = majburiy.filter((f) => bosh(qiymatlar[f.id]));
    if (bosh_.length > 0) return setError(`Majburiy field'larni to'ldiring: ${bosh_.map((f) => f.name).join(', ')}`);

    const fields = Object.fromEntries(majburiy.map((f) => [f.id, qiymatlar[f.id]]));
    const body: AdminBitimPatch = {
      stageId,
      ...(lost ? { lostReason } : {}),
      ...(majburiy.length > 0 ? { fields } : {}),
    };
    setBusy(true);
    setError('');
    const r = await saqla(body);
    setBusy(false);
    if (r.ok || r.konflikt) return onDone();
    if (r.xato?.code === 'required_fields') {
      setTalab(r.xato.details as AdminBitimRequiredFieldsDetails);
      setError("Reveo CRM bu bosqich uchun quyidagi field'larni so'rayapti");
      return;
    }
    setError(r.matn ?? 'Saqlanmadi');
  }

  return (
    <ModalForm onSubmit={() => void submit()} busy={busy} error={error || undefined} submitLabel="O'tkazish">
      <div className="bitim-pul">
        <Select<string>
          label="Sotuv voronkasi"
          value={pipelineId}
          options={meta.pipelines.map((p) => ({ value: p.id, label: p.name }))}
          onChange={(v) => {
            setPipelineId(v);
            setStageId(null);
            setSabab(null);
          }}
        />
        <Select<string>
          label="Bosqich"
          value={stageId}
          placeholder="Bosqichni tanlang"
          options={(pipeline?.stages ?? []).map((s) => ({
            value: s.id,
            label: s.name,
            hint: s.id === bitim.stage.id && pipelineId === bitim.pipeline.id ? 'hozirgi' : s.kind === 'won' ? 'yutildi' : s.kind === 'lost' ? "yo'qotildi" : undefined,
          }))}
          onChange={setStageId}
        />
      </div>

      {lost && (
        <div className="stack">
          {reasons.length > 0 && (
            <Select<string>
              label="Yo'qotish sababi"
              value={sabab}
              placeholder="Sababni tanlang"
              options={[...reasons.map((r) => ({ value: r, label: r })), { value: BOSHQA_SABAB, label: "Boshqa sabab (o'zim yozaman)" }]}
              onChange={setSabab}
            />
          )}
          {(reasons.length === 0 || sabab === BOSHQA_SABAB) && (
            <label className="field">
              <span>{reasons.length === 0 ? "Yo'qotish sababi" : 'Sabab'} (2–200 belgi)</span>
              <input value={sababMatn} minLength={2} maxLength={200} onChange={(e) => setSababMatn(e.target.value)} />
            </label>
          )}
        </div>
      )}

      {majburiy.length > 0 && (
        <div className="stack bitim-majburiylar">
          <p className="small">Bu bosqichga o'tish uchun to'ldirilishi shart:</p>
          {majburiy.map((f) => (
            <FieldQator
              key={f.id}
              field={f}
              value={qiymatlar[f.id]}
              multi={isMulti(f, bitim.fields[f.id])}
              majburiy
              onChange={(v) => setQiymatlar((q) => ({ ...q, [f.id]: v }))}
            />
          ))}
        </div>
      )}
      {kontaktMajburiy.length > 0 && (
        <p className="bitim-banner small">
          Kontaktning majburiy field'lari bo'sh: {kontaktMajburiy.map((f) => `«${f.name}»`).join(', ')}. Ularni bu yerdan
          to'ldirib bo'lmaydi: Reveo CRM'da kontakt kartochkasida to'ldiring, keyin qayta urinib ko'ring.
        </p>
      )}
    </ModalForm>
  );
}

// ── 409 ───────────────────────────────────────────────────────────────────

function KonfliktForm({
  konflikt,
  meta,
  saqla,
  onDone,
  onRequired,
}: {
  konflikt: { body: AdminBitimPatch; deal: AdminBitimKartaDto };
  meta: AdminBitimMuharrirMeta;
  saqla: Saqla;
  onDone: () => void;
  onRequired: (boshi: BosqichBoshi) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { body, deal } = konflikt;
  const pipeline = meta.pipelines.find((p) => p.id === deal.pipeline.id);
  const joy = `${deal.stage.name ?? deal.stage.id}${pipeline && meta.pipelines.length > 1 ? ` (${pipeline.name})` : ''}`;

  async function submit() {
    setBusy(true);
    setError('');
    const r = await saqla({ ...body, expectStageId: deal.stage.id });
    setBusy(false);
    if (r.ok) return onDone();
    if (r.konflikt) return; // moved again: this dialog now shows the newer stage
    if (r.xato?.code === 'required_fields' && body.stageId) {
      return onRequired({
        stageId: body.stageId,
        lostReason: body.lostReason,
        fields: body.fields,
        talab: r.xato.details as AdminBitimRequiredFieldsDetails,
      });
    }
    setError(r.matn ?? 'Saqlanmadi');
  }

  return (
    <ModalForm onSubmit={() => void submit()} busy={busy} error={error || undefined} submitLabel="Baribir saqlash">
      <p>
        Bitim boshqa bosqichga o'tgan: <strong>{joy}</strong>. O'zgarishingizni baribir saqlaysizmi?
      </p>
      <p className="muted small">
        Saqlanadigan o'zgarish: {ozgarishlar(body) || '—'}. Kartochka Bitimning hozirgi holatini ko'rsatyapti.
      </p>
    </ModalForm>
  );
}

// ── Contact and a new task (#36) ──────────────────────────────────────────

const MAX_TELEFON = 10;
const raqamlar = (p: string) => p.replace(/\D/g, '');

/**
 * The deal's contact in Reveo CRM: name and up to 10 phones (the whole list is
 * replaced). The Mijoz's own phone in the bot does not change.
 */
function KontaktKarta({
  bitimId,
  contact,
  onBitim,
  onUrinish,
}: {
  bitimId: string;
  contact: AdminBitimKartaDto['contact'];
  onBitim: (b: AdminBitimKartaDto) => void;
  onUrinish: () => void;
}) {
  if (!contact) {
    return (
      <section className="card stack">
        <h2 className="title">Kontakt</h2>
        <p className="muted">Bitimga kontakt biriktirilmagan</p>
      </section>
    );
  }
  return <KontaktForm key={JSON.stringify(contact)} bitimId={bitimId} contact={contact} onBitim={onBitim} onUrinish={onUrinish} />;
}

function KontaktForm({
  bitimId,
  contact,
  onBitim,
  onUrinish,
}: {
  bitimId: string;
  contact: NonNullable<AdminBitimKartaDto['contact']>;
  onBitim: (b: AdminBitimKartaDto) => void;
  onUrinish: () => void;
}) {
  const [name, setName] = useState(contact.name ?? '');
  const [phones, setPhones] = useState<string[]>(() => (contact.phones.length ? contact.phones.map(formatPhone) : ['']));
  const [state, setState] = useState<SaveState>({ kind: 'idle' });

  const body: AdminBitimKontaktPatch = {};
  if (name.trim() !== (contact.name ?? '')) body.name = name.trim() === '' ? null : name.trim();
  const toldirilgan = phones.map((p) => p.trim()).filter((p) => p !== '');
  if (JSON.stringify(toldirilgan.map(raqamlar)) !== JSON.stringify(contact.phones.map(raqamlar))) body.phones = toldirilgan;
  const dirty = Object.keys(body).length > 0;

  async function submit() {
    setState({ kind: 'saving' });
    try {
      const r = await adminApi<AdminBitimSaqlandiResponse>(
        'PATCH',
        `/bitimlar/${encodeURIComponent(bitimId)}/contact`,
        body,
      );
      onBitim(r.bitim); // remounts this form with Reveo CRM's answer
    } catch (e) {
      setState({ kind: 'error', text: xatoMatni(e) });
    } finally {
      onUrinish();
    }
  }

  return (
    <form
      className="card stack"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 className="title">Kontakt</h2>
      <label className="field">
        <span>Ism</span>
        <input value={name} maxLength={200} placeholder="Ismsiz" onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="field">
        <span>Telefonlar (ko'pi bilan {MAX_TELEFON} ta)</span>
        {phones.map((p, i) => (
          <div key={i} className="bitim-telefon">
            <input
              type="tel"
              inputMode="tel"
              aria-label={`Telefon ${i + 1}`}
              placeholder="+998 90 123 45 67"
              value={p}
              maxLength={30}
              onChange={(e) => setPhones((xs) => xs.map((x, j) => (j === i ? e.target.value : x)))}
            />
            <button
              type="button"
              className="icon-button"
              aria-label={`Telefon ${i + 1} ni olib tashlash`}
              onClick={() => setPhones((xs) => (xs.length === 1 ? [''] : xs.filter((_, j) => j !== i)))}
            >
              <Icon name="x" size={18} />
            </button>
          </div>
        ))}
        {phones.length < MAX_TELEFON && (
          <button type="button" className="link-button bitim-tozala" onClick={() => setPhones((xs) => [...xs, ''])}>
            + Telefon qo'shish
          </button>
        )}
      </div>
      {contact.emails.length > 0 && <p className="muted small">Email: {contact.emails.join(', ')}</p>}
      <p className="muted small">
        Kontakt Reveo CRM'da o'zgaradi (uning barcha Bitimlarida). Mijozning botdagi telefoni o'zgarmaydi.
      </p>
      <SaveBar state={state} dirty={dirty} />
    </form>
  );
}

/** The next working morning: tomorrow 10:00 in the browser's time, `YYYY-MM-DDTHH:mm`. */
function ertagaSoat10(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T10:00`;
}

/**
 * «Vazifa qo'shish»: a task of the deal in Reveo CRM (text, deadline, assignee
 * defaulting to the deal's). Existing tasks are not shown: the API does not give them.
 */
function VazifaForm({
  bitim,
  meta,
  onUrinish,
}: {
  bitim: AdminBitimKartaDto;
  meta: AdminBitimMuharrirMeta;
  onUrinish: () => void;
}) {
  const [text, setText] = useState('');
  const [due, setDue] = useState(ertagaSoat10);
  const [assignee, setAssignee] = useState(bitim.assignee?.id ?? MASUL_YOQ);
  const [busy, setBusy] = useState(false);
  const [natija, setNatija] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit() {
    const dueAt = localToIso(due);
    if (text.trim() === '') return setNatija({ ok: false, text: 'Vazifa matnini yozing' });
    if (!dueAt) return setNatija({ ok: false, text: 'Muddatni tanlang' });
    setBusy(true);
    setNatija(null);
    try {
      const r = await adminApi<AdminBitimVazifaResponse>('POST', `/bitimlar/${encodeURIComponent(bitim.id)}/tasks`, {
        text: text.trim(),
        dueAt,
        assigneeId: assignee === MASUL_YOQ ? null : assignee,
      } satisfies AdminBitimVazifaBody);
      if (r.status === 'created') {
        setNatija({ ok: true, text: `Vazifa Reveo CRM'ga qo'shildi, muddati ${qachon(r.task.dueAt)}` });
        setText('');
      } else {
        setNatija({ ok: true, text: "Bunday ochiq vazifa (shu matn va muddat) allaqachon bor: yangisi qo'shilmadi" });
      }
    } catch (e) {
      setNatija({ ok: false, text: xatoMatni(e) });
    } finally {
      setBusy(false);
      onUrinish();
    }
  }

  return (
    <form
      className="card stack"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 className="title">Vazifa qo'shish</h2>
      <label className="field">
        <span>Matn</span>
        <textarea rows={2} value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="bitim-ikki">
        <label className="field">
          <span>Muddat</span>
          <input type="datetime-local" value={due} required onChange={(e) => setDue(e.target.value)} />
        </label>
        <Select<string>
          label="Mas'ul"
          value={assignee}
          options={[{ value: MASUL_YOQ, label: "Mas'ul yo'q" }, ...xodimlar(meta, bitim)]}
          onChange={setAssignee}
        />
      </div>
      {natija && (
        <p className={natija.ok ? 'bitim-natija' : 'error'} role={natija.ok ? 'status' : 'alert'}>
          {natija.text}
        </p>
      )}
      <div className="row bitim-tugmalar">
        <button className="primary" type="submit" disabled={busy}>
          {busy ? 'Qo‘shilmoqda…' : "Vazifa qo'shish"}
        </button>
      </div>
    </form>
  );
}

// ── Read-only parts ───────────────────────────────────────────────────────

function MalumotKarta({ bitim, pipelineName }: { bitim: AdminBitimKartaDto; pipelineName: string | null }) {
  return (
    <section className="card stack">
      <h2 className="title">Ma'lumot</h2>
      <dl className="bitim-kv">
        <dt>Teglar</dt>
        <dd>
          {bitim.tags.length ? (
            <span className="bitim-teglar">
              {bitim.tags.map((t) => (
                <span key={t} className="badge botdan">
                  {t}
                </span>
              ))}
            </span>
          ) : (
            '—'
          )}
        </dd>
        <dt>Manba</dt>
        <dd>{bitim.source || '—'}</dd>
        <dt>Kiruvchi</dt>
        <dd>{bitim.inbox ? "Ha, «Kiruvchi arizalar»da" : `Yo'q, ${pipelineName ?? 'voronka'}da`}</dd>
        <dt>Summa</dt>
        <dd>{summa(bitim.amount, bitim.currency)}</dd>
        <dt>Yaratilgan</dt>
        <dd>{qachon(bitim.createdAt)}</dd>
        <dt>O'zgargan</dt>
        <dd>{qachon(bitim.updatedAt)}</dd>
        {bitim.closedAt && (
          <>
            <dt>Yopilgan</dt>
            <dd>{qachon(bitim.closedAt)}</dd>
          </>
        )}
        <dt>Reveo id</dt>
        <dd>
          <code>{bitim.id}</code>
        </dd>
      </dl>
    </section>
  );
}

const CRM_HOLATI: Record<AdminBitimMijozDto['arizalar'][number]['crmStatus'], string> = {
  sent: 'Yuborilgan',
  pending: 'Navbatda',
  failed: 'Yuborilmadi',
};

function MijozlarKarta({ mijozlar }: { mijozlar: AdminBitimMijozDto[] }) {
  return (
    <section className="card stack">
      <h2 className="title">Mijoz va Arizalar</h2>
      {mijozlar.length === 0 && (
        <p className="muted">Bog'langan Mijoz yo'q: Bitim botdan kelmagan va kontakti bot Arizalarida uchramagan</p>
      )}
      {mijozlar.map((m) => (
        <div key={m.telegramId} className="stack bitim-mijoz">
          <p>
            <strong>{m.name}</strong>
            {m.username && <span className="muted"> · @{m.username}</span>}
            <br />
            <span className="muted small">
              Botdagi telefon: {m.phone ? formatPhone(m.phone) : '—'} · Telegram ID {m.telegramId}
            </span>
          </p>
          <table className="table">
            <thead>
              <tr>
                <th>Ariza</th>
                <th>Loyiha</th>
                <th>Sana</th>
                <th>CRM</th>
              </tr>
            </thead>
            <tbody>
              {m.arizalar.map((a) => (
                <tr key={a.id}>
                  <td>
                    #{a.id} {a.turNomi}
                    {a.buBitimda && <span className="badge kiruvchi bitim-shu">shu Bitimda</span>}
                  </td>
                  <td>{a.loyihaNomi ?? '—'}</td>
                  <td className="nowrap">{qachon(a.createdAt)}</td>
                  <td>{CRM_HOLATI[a.crmStatus]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  );
}

const HARAKAT: Record<AdminBitimAuditDto['action'], string> = {
  deal: 'Bitim',
  contact: 'Kontakt',
  task: 'Vazifa',
};

function TarixKarta({ tarix }: { tarix: AdminBitimAuditDto[] }) {
  if (tarix.length === 0) return null;
  return (
    <section className="card stack">
      <h2 className="title">Admin-paneldagi tahrirlar</h2>
      <ul className="bitim-tarix">
        {tarix.map((a, i) => (
          <li key={i}>
            <span className="nowrap muted small">{qachon(a.at)}</span>{' '}
            <strong>{a.admin?.nomi ?? "o'chirilgan foydalanuvchi"}</strong> · {HARAKAT[a.action]}
            {ozgarishlar(a.request) && `: ${ozgarishlar(a.request)}`}
            {' — '}
            {a.result === 'ok' ? <span className="bitim-ok">saqlandi</span> : <span className="bitim-rad">{kodMatni(a.result)}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

