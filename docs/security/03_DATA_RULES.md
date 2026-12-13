# 3. Data rules

What client information TAPI keeps, why, how it is processed, when it is deleted, and how the rules change by country.
The numbers below are generated from `src/domain/dataPolicy.js`, the same file the retention job and the erasure service read, so this page and the behaviour cannot drift apart (a test checks it).

> **Not legal advice.** Retention periods and country clocks are conservative operating defaults. Have counsel confirm them for each market before you launch there. Only the Nigerian rules were re-checked against current sources while writing this; the other rows are from general knowledge and need confirming.

## 3.1 What is kept, and why

| Data | Where | Why we may keep it | How long | If the person asks us to delete it |
|---|---|---|---|---|
| name, email, password hash, verification status | `users`, `memberships`, `user_tokens` | Needed to make the booking | while the account is open | anonymise (account disabled, email and name replaced, password hash removed) |
| name, date of birth, nationality, phone | `travelers`, `customers` | Needed to make the booking | while the account is open | anonymise |
| passport number (encrypted), issue country, expiry, last four digits | `travelers` | Needed to make the booking | 180 days after the last trip ends, or on request | delete |
| trip briefs, itinerary items, approvals, chat with the assistant | `agent_trips`, `agent_trip_items`, `agent_trip_messages`, `agent_trip_approvals` | Needed to make the booking | 7 years after the trip (booking evidence) | keep booking facts, remove personal free text |
| order, payment, refund and ledger records (no card numbers; the payment provider holds them) | `orders`, `payments`, `payment_refund_requests`, `ledger_entries`, `supplier_ledger_entries`, `prepayment_checkouts` | Legal record-keeping | 7 years | keep (legal duty); personal fields already detached by anonymising the profile |
| WhatsApp and support conversation text, delivery events, handover notes | `channel_messages`, `channel_message_events`, `support_tickets`, `support_ticket_notes` | Needed to make the booking | 365 days, then text is redacted | redact text |
| sessions (IP, browser), sign-in lockout counters (hashed), audit trail of changes | `user_sessions`, `auth_throttles`, `audit_events`, `audit_logs` | Security and fraud prevention | sessions 30 days after they end; counters 7 days idle; audit trail with the financial records | sessions deleted; audit trail kept with the person's id replaced |
| raw webhook payloads from WhatsApp and the flight supplier (encrypted) | `whatsapp_webhook_inbox`, `duffel_webhook_inbox` | Security and fraud prevention | 30 and 90 days after processing | delete after retention |
| OAuth tokens for a person's own supplier account (encrypted) | `letsfg_connections`, `letsfg_oauth_states` | The person agreed | until disconnected | delete |

Card numbers are never stored by TAPI: the payment provider (Paystack) holds them.

## 3.2 How it is processed

- **Collected from the traveller or their agent**: name, date of birth, nationality, phone, email, passport details, trip wishes, WhatsApp messages.
- **Used for**: searching and booking trips, paying, support, security. Not for advertising, and not sold.
- **Shared with**: the airline or hotel supplier (only what the booking needs, including passport details for flights), the payment provider, WhatsApp/Meta (messages), the email provider (verification and reset emails).
- **The AI assistant** sees only the traveller's home airport and preferences. Name, passport, contact details and payment details are kept out of what the model receives (`src/agent/piiBoundary.js`). While the Gemini free tier is used, only synthetic data may be sent: its provider may use inputs to improve products.
- **Protected at rest**: passport numbers and webhook payloads are encrypted (AES-256-GCM); passwords are scrypt hashes; sign-in lockout counters hold only hashes of emails and IPs.
- **Tenant separation**: every query is scoped to the agency taken from the verified credential, never from client input.

## 3.3 When it is deleted

The retention job (`npm run retention`, dry run; add `-- --apply` to delete) enforces these automatically. Schedule it daily after you have read a dry run.

| Rule | Period |
|---|---|
| Used or expired email tokens | 7 days |
| Ended sign-in sessions | 30 days |
| Idle lockout counters | 7 days |
| Expired OAuth handshake states | 1 day |
| Processed WhatsApp / supplier webhook payloads | 30 / 90 days |
| Message text (metadata is kept) | 365 days |
| Saved passport details | 180 days after the last trip ends (`PASSPORT_RETENTION_DAYS`, 0 switches it off) |
| Orders, payments, refunds, ledgers, audit trail | 7 years, then reviewed (never deleted by the job) |

**Erasure on request** (`src/services/dataSubject.js`, one transaction, scoped to the agency): the traveller profile and customer record are anonymised, passport data removed, the account disabled with its email and name replaced and password hash removed, sessions revoked, tokens and supplier connections deleted, WhatsApp identity detached and message text redacted, trip chat text removed. Orders, payments, refunds, ledgers and the audit trail stay, because the law requires them, but no longer point at a named person. An audit event without personal data records that the erasure happened.

## 3.4 Rules that change by country

| Country | Law | Tell the regulator of a breach within | Answer a data request within | Moving data across borders |
|---|---|---|---|---|
| NG | Nigeria Data Protection Act 2023 (NDPA) and the NDPC GAID 2025 | 72 hours | 30 days | adequacy decision or approved safeguards; a data protection impact assessment is required for transfers |
| EU | GDPR | 72 hours | 30 days | adequacy decision or standard contractual clauses |
| UK | UK GDPR and Data Protection Act 2018 | 72 hours | 30 days | UK adequacy regulations or the UK addendum / IDTA |
| ZA | Protection of Personal Information Act (POPIA) | as soon as reasonably possible | 30 days | recipient bound by equivalent law or contract, or consent |
| KE | Data Protection Act 2019 | 72 hours | 30 days | safeguards or consent; some data may need to stay in Kenya |
| GH | Data Protection Act 2012 (Act 843) | as soon as reasonably possible | 30 days | adequate protection in the destination |
| US | state laws, e.g. California CCPA/CPRA | as soon as reasonably possible | 45 days | no general restriction |
| Others | strictest applicable rules | 72 hours | 30 days | with safeguards |

When more than one country is involved (a Kenyan traveller booked by a Nigerian agency), the shortest clock applies (`strictestRules()`).

**Nigeria (the home market), confirmed against current sources:** the NDPA 2023 requires notifying the NDPC within 72 hours of becoming aware of a breach that risks people's rights (s.40; GAID 2025 art. 33), telling affected people without delay when the risk is high, a data protection impact assessment for cross-border transfers, and (for controllers of major importance) NDPC registration and an annual compliance audit return by 31 March. Moving data out of Nigeria needs an adequacy decision or approved safeguards, which matters because TAPI's suppliers, hosting and AI provider may sit abroad.

## 3.5 What is not built yet

- **Access/portability export** ("send me my data"): handled by hand today. The inventory above says where to look.
- **A traveller-facing delete button**: erasure exists as a service; there is no screen or API route for it yet, so requests go through staff.
- **Privacy notice and consent wording**, a processing register for the NDPC, a data protection officer decision, and processor agreements with each supplier are business and legal tasks.
- **Where the database and backups are hosted** decides which cross-border rules apply; this has not been decided.
