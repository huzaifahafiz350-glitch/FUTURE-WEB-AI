# Payments and email

## Manual payment

Write your payment instructions (for example your bKash merchant number) in **Super Admin → System settings**. The customer sends a transaction ID. The plan starts only when an administrator approves it in **Payments**, after checking the money in the account. A transaction ID can be used once.

## UddoktaPay (optional)

1. Set `UDDOKTAPAY_BASE_URL` to the address of your UddoktaPay panel.
2. Set `UDDOKTAPAY_API_KEY`, or save it in **System settings**.
3. Set `PUBLIC_API_URL` to `https://your-site/api` or `https://api.your-domain/api`.
4. Try it with the sandbox first.

What the browser says is never trusted. The server asks UddoktaPay about the invoice and checks the status, the amount and our own payment number before the plan starts. The same payment can arrive twice without giving two periods.

## Email

Supabase sends confirmation and password emails. `SMTP_URL` (for example `smtps://user:password@smtp.example.com:465`) and `MAIL_FROM` are for invitations and alerts. Without them, a team owner can copy the invitation link.
