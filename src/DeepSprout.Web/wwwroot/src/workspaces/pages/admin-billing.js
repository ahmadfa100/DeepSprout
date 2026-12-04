// Platform Admin → Sandbox Billing. Every figure comes from GET /api/admin/billing, which reads the
// SQL billing tables (verified Stripe webhooks). Nothing here is browser-local or invented.
import * as u from '../ui.js';
import * as ds from '../ds.js';
import {workspaceRequest} from '../workspace-api.js';

const esc = u.esc;
const usd = cents => new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format((Number(cents) || 0) / 100);
const day = value => value ? new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',dateStyle:'medium'})
  .format(new Date(value.endsWith('Z') ? value : value+'Z')) : '—';
const plan = value => value === 'Annual' ? 'Plus Annual' : 'Plus Monthly';
const reason = value => ({subscription_create:'First payment',subscription_cycle:'Renewal',subscription_update:'Plan change'})[value] || 'Invoice';
const statusLabel = (status,ending) => ({Active:ending ? 'Active · ends at period end' : 'Active',PastDue:'Past due',
  Pending:'Checkout started',Incomplete:'Payment incomplete',Expired:'Ended without payment'})[status] || status;
// Status always carries text and a shape, never colour alone.
const badge = (text,tone) => `<span class="billing-badge is-${tone}"><span aria-hidden="true">${tone === 'good' ? '✓' : tone === 'bad' ? '✕' : '◷'}</span> ${esc(text)}</span>`;
const subscriptionTone = status => status === 'Active' ? 'good' : ['PastDue','Unpaid','Cancelled','Expired'].includes(status) ? 'bad' : 'wait';
const pageOf = route => Math.max(1,Number.parseInt(route.query.get('page'),10) || 1);

export async function load(route) {
  if (!document.querySelector('link[data-admin-billing]')) {
    const link = Object.assign(document.createElement('link'),{rel:'stylesheet',href:new URL('./admin-billing.css',import.meta.url).href});
    link.dataset.adminBilling = '';
    document.head.append(link);
  }
  return workspaceRequest('/api/admin/billing?page='+pageOf(route));
}

export function render(data,route) {
  const m = data.metrics;
  const page = pageOf(route);
  const head = ds.pageHead({eyebrow:'Stripe Sandbox — Demo Financial Data',title:'Sandbox Billing',
    lead:'DeepSprout Plus subscriptions and invoices recorded from signed Stripe Sandbox webhooks. These are test payments, not company revenue.'});
  const setup = !data.configured ? u.note('Stripe Sandbox keys are not configured on this server. No checkout can start.') :
    !data.webhookConfigured ? u.note('Stripe:WebhookSecret is not configured, so no payment can be confirmed. Start the Stripe CLI listener and store its signing secret.') : '';
  const tiles = ds.kpis([
    ds.kpi({label:'Active Plus subscriptions',glyph:'people',value:m.activeSubscriptions,hint:`${m.monthlyActive} monthly · ${m.annualActive} annual`}),
    ds.kpi({label:'Monthly subscribers',glyph:'calendar',value:m.monthlyActive}),
    ds.kpi({label:'Annual subscribers',glyph:'calendar',value:m.annualActive}),
    ds.kpi({label:'Cancellation scheduled',glyph:'clock',value:m.cancelScheduled,hint:'Still active until period end'}),
    ds.kpi({label:'Past due or unpaid',glyph:'alert',value:m.pastDueOrUnpaid,tone:m.pastDueOrUnpaid ? 'warning' : ''}),
    ds.kpi({label:'Successful Sandbox payments',glyph:'check',value:m.successfulPayments,hint:`${m.failedPayments} failed attempts recorded`}),
    ds.kpi({label:'Gross Sandbox collected',glyph:'chart',value:usd(m.grossCollectedMinor),hint:'Paid invoices only · USD · refunds not modelled'}),
    ds.kpi({label:'MRR estimate',glyph:'chart',value:usd(m.mrrEstimateMinor),hint:'Recurring-revenue estimate (annual ÷ 12), not collected money'})
  ]);
  const payments = data.payments.length ? u.table(['Date','Person','Plan','Description','Amount','Status'],data.payments.map(row=>({cells:[
    esc(day(row.paidAtUtc || row.invoiceCreatedAtUtc)),
    u.link(row.person,'admin/users/'+row.accountId,'text-link'),
    esc(plan(row.plan)),esc(reason(row.billingReason)),esc(usd(row.amountMinor)+' '+row.currency),
    row.status === 'Paid' ? badge('Paid','good') : badge('Payment failed','bad')
  ]}))) : '<p class="panel">No Stripe Sandbox invoices have been recorded yet.</p>';
  const paging = '<div class="actions">'+(page > 1 ? u.link('Newer payments','admin/billing?page='+(page-1)) : '')+
    (data.hasMorePayments ? u.link('Older payments','admin/billing?page='+(page+1)) : '')+'</div>';
  const subscriptions = data.subscriptions.length ? u.table(['Person','Plan','Status','Price','Period end','Started'],data.subscriptions.map(row=>({cells:[
    u.link(row.person,'admin/users/'+row.accountId,'text-link'),esc(plan(row.plan)),
    badge(statusLabel(row.status,row.cancelAtPeriodEnd),subscriptionTone(row.status)),
    esc(usd(row.unitAmountMinor)+(row.plan === 'Annual' ? ' / year' : ' / month')),
    esc(day(row.cancelAtUtc || row.currentPeriodEndUtc)),esc(day(row.createdAtUtc))
  ]}))) : '<p class="panel">No subscriptions yet.</p>';
  const w = data.webhooks;
  const webhooks = u.table(['Webhook events','Count'],[
    {cells:['Processed',w.processed]},{cells:['Ignored (unknown or unrelated object — never grants Plus)',w.ignored]},
    {cells:['Failed, waiting for Stripe to retry',w.failed]},{cells:['Repeated deliveries absorbed',w.repeatedDeliveries]}
  ])+(w.recentProblems.length ? u.table(['Event type','Status','Reason','Deliveries','Last received'],w.recentProblems.map(row=>({cells:[
    esc(row.eventType),esc(row.status),esc(row.errorCategory || '—'),row.deliveryCount,esc(day(row.receivedAtUtc))
  ]}))) : '');
  return head+setup+`<p class="billing-sandbox-ribbon" role="note">Stripe Sandbox — Demo Financial Data · as of ${esc(day(data.asOfUtc))} (UTC)</p>`+tiles+
    ds.panel({title:'Recent invoices and payments',body:payments+paging})+
    ds.panel({title:'Subscriptions (most recently changed)',body:subscriptions})+
    ds.panel({title:'Webhook processing',body:webhooks});
}
