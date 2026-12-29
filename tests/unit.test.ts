import { claimsConfirmation, decrypt, encrypt, isPrivateAddress, signWebhook, ungroundedNumbers, verifyWebhook } from '@fwai/core'
import { asksForHuman, DEFAULT_HOURS, detectLanguage, isOpen, matchFaq, parseCsv, toCsv, validateWorkflow, type Workflow } from '@fwai/shared'
import { describe, expect, it } from 'vitest'
import { closeReason, readContent } from '../apps/whatsapp-worker/src/baileys.ts'

describe('language', () => {
  it.each([['ডেলিভারি চার্জ কত?', 'bn'], ['delivery charge koto?', 'banglish'], ['apnader shop kothay', 'banglish'], ['How much is delivery?', 'en'], ['Where is your shop?', 'en'], ['আপনাদের iPhone আছে?', 'bn']])('%s is %s', (t, l) => expect(detectLanguage(t)).toBe(l))
  it('notices when somebody wants a person', () => {
    for (const t of ['I want to talk to a human', 'একজন মানুষের সাথে কথা বলতে চাই', 'কাস্টমার কেয়ার এর নাম্বার দিন', 'agent please']) expect(asksForHuman(t), t).toBe(true)
    for (const t of ['delivery charge koto', 'মানুষ কেমন আছে?']) expect(asksForHuman(t), t).toBe(false)
  })
})

describe('FAQ matching', () => {
  const faqs = [
    { id: 'a', question: 'What is the delivery charge?', answer: '60', keywords: ['delivery charge', 'ডেলিভারি চার্জ'] },
    { id: 'b', question: 'Do you have a shop in Chittagong?', answer: 'Yes', keywords: ['chittagong'] },
  ]
  const id = (t: string) => matchFaq(t, faqs)?.faq.id ?? null
  it('matches exact questions, keywords and Bengali', () => {
    expect(id('what is the delivery charge')).toBe('a')
    expect(id('vai delivery charge koto taka lagbe?')).toBe('a')
    expect(id('ডেলিভারি চার্জ কত?')).toBe('a')
    expect(id('chittagong?')).toBe('b')
  })
  it('does not guess', () => {
    expect(id('Can I return a product that I bought in Chittagong last week?')).toBeNull()
    expect(id('refund policy')).toBeNull()
    expect(id('')).toBeNull()
  })
  it('does not choose between two equal matches', () => expect(matchFaq('price', [{ id: '1', question: 'x', answer: '', keywords: ['price'] }, { id: '2', question: 'y', answer: '', keywords: ['price'] }])).toBeNull())
})

describe('answer checks', () => {
  const kb = 'T-shirt price 1,200 taka. Delivery ৬০ টাকা, 2-3 days. Call 01921662286.'
  it('accepts numbers that the owner wrote, in any digits or format', () => expect(ungroundedNumbers('দাম ১২০০ টাকা, ডেলিভারি 60 taka. 01921-662286', kb)).toEqual([]))
  it('finds invented numbers', () => { expect(ungroundedNumbers('It costs 950 taka', kb)).toEqual(['950']); expect(ungroundedNumbers('You get 15% off', kb)).toEqual(['15']) })
  it('finds invented confirmations', () => {
    for (const t of ['Your payment has been received.', 'আপনার পেমেন্ট পেয়েছি', 'Your order is confirmed!', 'আপনার অর্ডার কনফার্ম করা হয়েছে', 'apnar payment peyechi']) expect(claimsConfirmation(t), t).toBe(true)
    for (const t of ['You can pay with bKash after you order.', 'অর্ডার করতে নাম ও ঠিকানা দিন', 'Delivery takes 2 days']) expect(claimsConfirmation(t), t).toBe(false)
  })
})

describe('business hours', () => {
  const day = { open: true, from: '20:00', to: '02:00' }, off = { open: false, from: '09:00', to: '17:00' }
  const h = { enabled: true, days: { sun: day, mon: off, tue: off, wed: off, thu: off, fri: off, sat: off } }
  it('handles nights that cross midnight, in the time zone of the business', () => {
    expect(isOpen(h, 'Asia/Dhaka', new Date('2026-01-04T15:00:00Z'))).toBe(true) // Sunday 21:00
    expect(isOpen(h, 'Asia/Dhaka', new Date('2026-01-04T19:30:00Z'))).toBe(true) // Monday 01:30
    expect(isOpen(h, 'Asia/Dhaka', new Date('2026-01-04T20:30:00Z'))).toBe(false) // Monday 02:30
    expect(isOpen(DEFAULT_HOURS, 'UTC')).toBe(true)
  })
})

describe('automation validation', () => {
  const node = (id: string, type: string, data = {}) => ({ id, type, data, position: { x: 0, y: 0 } })
  const edge = (source: string, target: string, sourceHandle = 'out') => ({ id: `${source}-${target}`, source, target, sourceHandle })
  const check = (nodes: object[], edges: object[]) => validateWorkflow({ nodes, edges } as Workflow).map((i) => i.message)
  const t = node('t', 'trigger.keyword', { keywords: ['price'] }), a = node('a', 'action.send_message', { text: 'Hi' })
  it('accepts a complete rule', () => expect(check([t, a], [edge('t', 'a')])).toEqual([]))
  it('refuses broken rules', () => {
    expect(check([a], [])).toContain('Add a trigger to start the rule')
    expect(check([t], [])).toContain('Add at least one action')
    expect(check([t, a], [])[0]).toMatch(/not connected/)
    expect(check([t, node('a', 'action.send_message', { text: '' })], [edge('t', 'a')])[0]).toMatch(/Write a message/)
    expect(check([t, a, node('b', 'action.ai_reply')], [edge('t', 'a'), edge('a', 'b'), edge('b', 'a')])).toContain('The rule loops back on itself')
    expect(check([t, node('c', 'condition.business_hours'), a], [edge('t', 'c'), edge('c', 'a')])[0]).toMatch(/Yes or No/)
  })
})

describe('security helpers', () => {
  it('encrypts with a context, so data cannot move between tenants', () => {
    const box = encrypt('secret', 'org-1')
    expect(box.toString('latin1')).not.toContain('secret')
    expect(decrypt(box, 'org-1').toString()).toBe('secret')
    expect(() => decrypt(box, 'org-2')).toThrow()
    box[box.length - 1]! ^= 1
    expect(() => decrypt(box, 'org-1')).toThrow()
  })
  it('signs webhooks and refuses changed or old ones', () => {
    const now = Date.now(), t = Math.floor(now / 1000), sig = signWebhook('s', t, '{"a":1}')
    expect(verifyWebhook('s', sig, '{"a":1}')).toBe(true)
    expect(verifyWebhook('s', sig, '{"a":2}')).toBe(false)
    expect(verifyWebhook('other', sig, '{"a":1}')).toBe(false)
    expect(verifyWebhook('s', sig, '{"a":1}', 300, now + 600_000)).toBe(false)
  })
  it('knows private addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '::1', 'fd00::1', '::ffff:10.0.0.1', '::ffff:7f00:1']) expect(isPrivateAddress(ip), ip).toBe(true)
    for (const ip of ['8.8.8.8', '2606:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false)
  })
  it('keeps CSV cells from running as formulas and reads its own files', () => {
    const csv = toCsv([{ a: '=1+1', b: 'x, "y"\nz' }])
    expect(csv).toContain("'=1+1")
    expect(parseCsv(csv)).toEqual([{ a: "'=1+1", b: 'x, "y"\nz' }])
  })
})

describe('Baileys adapter', () => {
  it('decides what a closed connection means', () => {
    expect(closeReason(401, true)).toBe('logged_out')
    expect(closeReason(440, true)).toBe('replaced')
    expect(closeReason(515, true)).toBe('restart')
    expect(closeReason(408, true)).toBe('retry')
    expect(closeReason(408, false)).toBe('qr_timeout')
    expect(closeReason(undefined, true)).toBe('retry')
  })
  it('reads message content', () => {
    const m = (message: object) => readContent({ key: {}, message } as never)
    expect(m({ conversation: 'hi' })).toEqual({ text: 'hi', type: 'text' })
    expect(m({ ephemeralMessage: { message: { extendedTextMessage: { text: 'yo' } } } })).toEqual({ text: 'yo', type: 'text' })
    expect(m({ imageMessage: { caption: 'this one?' } })).toEqual({ text: 'this one?', type: 'image' })
    expect(m({ reactionMessage: { text: '👍' } })).toBeNull()
  })
})
