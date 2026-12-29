import { BRAND, COUNT_METRICS, FEATURES, METRIC_LABELS, type Feature, type Features, type Limits } from '@fwai/shared'
import { buttonClass, cx, Logo, Mark, Notice } from '@fwai/ui'
import { ArrowRight, Check, Mail, MessageCircle, UserRound } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { ThemeButton } from '../../components/shell.tsx'
import { compact, money } from '../../lib/format.ts'
import { useApi, useSession } from '../../lib/session.tsx'

type Plan = { id: string; key: string; name: string; description: string; price: string; currency: string; billingDays: number; limits: Limits; features: Features }
type Config = { plans: Plan[]; supportEmail: string; supportWhatsapp: string[]; announcements: { id: string; title: string; body: string }[] }
const wrap = 'mx-auto w-full max-w-[1200px] px-5 lg:px-8'

function Bubble({ me, by, children }: { me?: boolean; by?: string; children: string }) {
  return <div className={cx('grid max-w-[82%] gap-0.5', me ? 'justify-self-end justify-items-end' : 'justify-items-start')}><p lang="bn" className={cx('rounded-2xl px-3.5 py-2 text-[15px] leading-snug', me ? 'rounded-br-sm bg-[#0b0b0a] text-white' : 'rounded-bl-sm bg-[#efeee8] text-[#0b0b0a]')}>{children}</p>{by && <span className="px-1 text-xs text-[#5c5b55]">{by}</span>}</div>
}
/** An example chat that shows the three things the product does: answer, answer from knowledge, and stop when unsure. */
const DemoChat = () => (
  <figure className="m-0 grid gap-2.5">
    <div className="rounded-[28px] bg-white p-3 text-[#0b0b0a] shadow-[0_30px_60px_-20px_rgb(11_11_10/0.45)] ring-1 ring-black/10">
      <div className="flex items-center gap-3 border-b border-[#e3e2da] px-2 pb-3 pt-1"><span className="grid size-10 place-items-center rounded-full bg-[#ffd60a]"><Mark size={24} inverted /></span><div><p className="font-display font-semibold leading-tight">Rahim Fashion</p><p className="text-xs text-[#5c5b55]">Assistant is on</p></div></div>
      <div className="grid gap-3 px-1 py-4">
        <Bubble>ভাই, ঢাকার বাইরে ডেলিভারি চার্জ কত?</Bubble>
        <Bubble me by="Answered from FAQs">ঢাকার বাইরে ডেলিভারি চার্জ ১২০ টাকা। ২ থেকে ৩ দিন লাগে।</Bubble>
        <Bubble>cotton panjabi ta XL ache?</Bubble>
        <Bubble me by="AI, from the knowledge base">Ji, cotton panjabi XL size e ache. Dam 1,450 taka.</Bubble>
        <Bubble>আমি পেমেন্ট করেছি, পেয়েছেন?</Bubble>
        <Bubble me by="Not guessed, handed over">বিষয়টি নিশ্চিত হয়ে জানানোর জন্য আমাদের টিমের একজন আপনার সাথে কথা বলবেন।</Bubble>
        <p className="mx-auto flex items-center gap-1.5 rounded-full bg-[#ffd60a] px-3 py-1 text-xs font-medium"><UserRound size={13} />Karim from your team joined</p>
      </div>
    </div>
    <figcaption className="text-center text-xs">Example conversation</figcaption>
  </figure>
)

const steps = [
  ['Scan a QR code', 'Link your WhatsApp number from your phone, the same way as WhatsApp Web.'],
  ['Teach it your business', 'Write your prices, delivery rules and answers, or import them from a file.'],
  ['Watch it work', 'Every chat lands in one shared inbox. Take over any conversation with one message.'],
]
const parts: [string, string][] = [
  ['Speaks like your customers', 'Bangla, Banglish or English. The reply comes in the language of the question.'],
  ['Your words only', 'Prices and policies come from what you wrote. Numbers that you never gave are blocked before they are sent.'],
  ['Shared inbox', 'Assign chats, add private notes and tags, and see who is waiting.'],
  ['Rules you can see', 'Draw what should happen: a keyword, a condition, then a reply, a tag or a person.'],
  ['Teams and roles', 'Owner, admin, agent and viewer, and you decide what each may do.'],
  ['Connects to your tools', 'API keys with limits, and signed webhooks for every important event.'],
]

export function Landing() {
  const { me } = useSession(), cfg = useApi<Config>('/public/config').data
  const start = me ? '/app' : '/register'
  return (
    <div className="bg-paper">
      <div className="bg-[#ffd60a] text-[#0b0b0a]">
        <header className={cx(wrap, 'flex h-18 items-center justify-between gap-4')}><Logo size={34} inverted /><nav aria-label="Site" className="flex items-center gap-1 text-sm sm:gap-5"><a href="#how" className="hover:underline max-md:hidden">How it works</a><a href="#plans" className="hover:underline max-md:hidden">Plans</a><a href="#contact" className="hover:underline max-md:hidden">Contact</a><Link to={me ? '/app' : '/login'} className="inline-flex h-10 items-center rounded-lg bg-[#0b0b0a] px-4 font-medium text-white">{me ? 'Open dashboard' : 'Log in'}</Link></nav></header>
        <div className={cx(wrap, 'grid items-center gap-10 pb-16 pt-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-16 lg:pb-24 lg:pt-12')}>
          <div className="grid gap-6"><h1 className="text-[clamp(40px,6.2vw,76px)] font-bold leading-[0.98] tracking-tight">WhatsApp support that knows your business</h1><p className="max-w-[46ch] text-lg leading-relaxed">Future Web AI answers customers day and night from the information that you give it. When it is not sure, it does not guess. It calls you.</p><div className="flex flex-wrap gap-3"><Link to={start} className="inline-flex h-13 items-center gap-2 rounded-xl bg-[#0b0b0a] px-6 text-base font-semibold text-white">{me ? 'Open dashboard' : 'Start free'}<ArrowRight size={18} /></Link><a href="#how" className="inline-flex h-13 items-center rounded-xl border-2 border-[#0b0b0a] px-6 text-base font-semibold">See how it works</a></div></div>
          <DemoChat />
        </div>
      </div>
      {cfg?.announcements[0] && <div className={cx(wrap, 'pt-8')}><Notice title={cfg.announcements[0].title}>{cfg.announcements[0].body}</Notice></div>}
      <section id="how" className={cx(wrap, 'scroll-mt-6 py-16 lg:py-24')}><h2 className="max-w-[18ch] text-[clamp(30px,4vw,48px)] font-bold leading-[1.05]">Ready in three steps</h2><ol className="mt-10 grid gap-8 md:grid-cols-3">{steps.map(([t, d], i) => <li key={t} className="grid content-start gap-3 border-t-4 border-ink pt-5"><span className="font-display text-5xl font-bold leading-none">{i + 1}</span><h3 className="text-xl">{t}</h3><p className="text-soft">{d}</p></li>)}</ol></section>
      <section className="bg-[#0b0b0a] text-white"><div className={cx(wrap, 'grid gap-12 py-16 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)] lg:py-24')}><h2 className="text-[clamp(30px,4vw,48px)] font-bold leading-[1.05]">It says no when it should</h2><dl className="grid gap-x-10 gap-y-8 sm:grid-cols-2">{parts.map(([t, d]) => <div key={t} className="grid content-start gap-1.5"><dt className="font-display text-xl font-semibold text-[#ffd60a]">{t}</dt><dd className="text-[#c9c8c0]">{d}</dd></div>)}</dl></div></section>
      <section id="plans" className={cx(wrap, 'scroll-mt-6 py-16 lg:py-24')}><h2 className="text-[clamp(30px,4vw,48px)] font-bold leading-[1.05]">Plans</h2><p className="mt-3 max-w-[60ch] text-soft">Prepaid. Nothing renews by itself, and a finished plan falls back to Free.</p><div className="mt-10"><PlanGrid plans={cfg?.plans ?? []} action={(p) => <Link to={start} className={buttonClass(p.key === 'business' ? 'dark' : 'plain')}>{Number(p.price) ? 'Choose' : 'Start free'}</Link>} /></div></section>
      <section id="contact" className="bg-[#ffd60a] text-[#0b0b0a]"><div className={cx(wrap, 'grid items-end gap-8 py-16 md:grid-cols-2')}><h2 className="max-w-[14ch] text-[clamp(30px,4vw,48px)] font-bold leading-[1.05]">Questions? Talk to a person</h2><ul className="grid gap-3 text-lg">{(cfg?.supportWhatsapp ?? BRAND.whatsapp).map((w) => <li key={w}><a className="flex items-center gap-3 font-semibold hover:underline" href={`https://wa.me/88${w.replace(/\D/g, '').replace(/^88/, '')}`} target="_blank" rel="noreferrer"><MessageCircle size={20} />{w}</a></li>)}<li><a className="flex items-center gap-3 font-semibold break-all hover:underline" href={`mailto:${cfg?.supportEmail ?? BRAND.email}`}><Mail size={20} className="shrink-0" />{cfg?.supportEmail ?? BRAND.email}</a></li></ul></div></section>
      <Footer />
    </div>
  )
}
const Footer = () => <footer className="bg-paper"><div className={cx(wrap, 'flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-8 text-sm text-soft')}><span>© {new Date().getFullYear()} {BRAND.company}</span><span className="flex items-center gap-5"><Link to="/terms" className="hover:text-ink">Terms</Link><Link to="/privacy" className="hover:text-ink">Privacy</Link><ThemeButton /></span><p className="basis-full text-[13px]">Future Web AI is not made by, connected to or approved by WhatsApp or Meta. Linking a number through a QR code is subject to WhatsApp's terms and can lead to limits on that number.</p></div></footer>

/** "Team members" becomes "team member" when there is one. Names such as WhatsApp and AI keep their capitals. */
const word = (label: string, n: number) => { const s = /^[A-Z][a-z]+ /.test(label) ? label.toLowerCase() : label; return n === 1 ? s.replace(/s$/, '') : s }
export function PlanGrid({ plans, action, current }: { plans: Plan[]; action: (p: Plan) => React.ReactNode; current?: string }) {
  return (
    <div className="grid gap-px overflow-hidden rounded-2xl border bg-line sm:grid-cols-2 xl:grid-cols-4">
      {plans.map((p) => { const hot = p.key === 'business', lim = (k: keyof Limits) => (p.limits[k] < 0 ? 'Unlimited' : compact(p.limits[k])); return (
        <article key={p.id} className={cx('flex flex-col gap-5 p-6', hot ? 'bg-[#ffd60a] text-[#0b0b0a]' : 'bg-paper')}>
          <header className="grid gap-1"><h3 className="text-2xl">{p.name}{current === p.id && <span className="ml-2 align-middle text-xs font-medium">Your plan</span>}</h3><p className={cx('text-sm', !hot && 'text-soft')}>{p.description}</p></header>
          <p className="flex items-baseline gap-1.5"><span className="font-display text-4xl font-bold leading-none">{money(p.price, p.currency)}</span><span className={cx('text-sm', !hot && 'text-soft')}>/ {p.billingDays} days</span></p>
          <ul className="grid flex-1 content-start gap-2 text-sm">{[...COUNT_METRICS, 'AI_REQUESTS' as const].map((k) => <li key={k} className="flex gap-2"><Check size={16} className="mt-0.5 shrink-0" />{lim(k)} {word(METRIC_LABELS[k], p.limits[k])}{k === 'AI_REQUESTS' && ' a month'}</li>)}<li className="flex gap-2"><Check size={16} className="mt-0.5 shrink-0" />Knowledge base and inbox</li>{(Object.keys(FEATURES) as Feature[]).filter((f) => p.features[f]).map((f) => <li key={f} className="flex gap-2"><Check size={16} className="mt-0.5 shrink-0" />{FEATURES[f]}</li>)}</ul>
          {action(p)}
        </article>) })}
    </div>
  )
}

const TERMS: [string, string][] = [
  ['The service', 'Future Web AI helps a business answer its own WhatsApp customers. You are responsible for the information that you add, for what is sent from your numbers, and for the people that you invite.'],
  ['WhatsApp', 'Numbers are linked through WhatsApp Web, which is not an official business connection. WhatsApp can limit or block a number that uses automation. You accept this risk when you link a number. Future Web AI is not connected to WhatsApp or Meta.'],
  ['What is not allowed', 'Spam, bulk or cold messages, fraud, illegal goods, and pretending to be somebody else. The service can only reply to people who wrote to you first. We may stop an account that breaks these rules.'],
  ['AI answers', 'Answers are written by software from your information. They can still be wrong. Check your knowledge base, and look at your inbox often.'],
  ['Payment', 'Plans are prepaid for a fixed number of days and do not renew by themselves. When a plan ends, the workspace moves to the Free limits and your data stays.'],
  ['Availability', 'We work to keep the service running but do not promise that it is never interrupted.'],
]
const PRIVACY: [string, string][] = [
  ['What we keep', 'Your account details, your workspace settings, your contacts and conversations, usage counts, and records of important actions. WhatsApp login data is stored encrypted.'],
  ['Who can see it', 'Only the members of your workspace. Our staff cannot open your conversations unless your workspace allows it for a limited time, and every look is recorded in your activity list.'],
  ['Who we share it with', 'To write an answer, the customer question, the recent chat and your knowledge base are sent to Google Gemini. Data is stored with our database provider, Supabase. We do not sell data.'],
  ['Your customers', 'You decide why and how their data is used, so tell them that an assistant may answer. You can delete a contact and all its messages at any time.'],
  ['Leaving', 'You can ask for the deletion of your account under Account settings. We then remove the account and the workspaces that only you own.'],
]
export function Legal() {
  const terms = useLocation().pathname === '/terms'
  return <div className="flex min-h-dvh flex-col bg-paper"><header className="bg-[#ffd60a] text-[#0b0b0a]"><div className={cx(wrap, 'grid gap-12 pb-10 pt-5')}><Link to="/" className="w-fit"><Logo size={32} inverted /></Link><h1 className="text-5xl font-bold">{terms ? 'Terms' : 'Privacy'}</h1></div></header><main className={cx(wrap, 'grid flex-1 gap-8 py-12')}>{(terms ? TERMS : PRIVACY).map(([t, d]) => <section key={t} className="grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,2.4fr)] md:gap-8"><h2 className="text-xl">{t}</h2><p className="max-w-[68ch] leading-relaxed text-soft">{d}</p></section>)}</main><Footer /></div>
}
