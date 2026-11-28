# Link consultants' WhatsApp Business app numbers to the CRM

For company numbers that consultants keep using in the **WhatsApp Business app** on their phones.
Once linked, everything they send and receive there shows up in the CRM in real time, under that
consultant, with their last 6 months of chats. Consultants keep chatting on the phone; in the CRM
those chats are read-only (ADR 0034).

Do the main number first (`connect-whatsapp-number.md`).

## Part A: once, for the company (Meta)

1. **Verify the business** in Meta Business Manager: business.facebook.com/settings > Security
   Center > Start verification. Meta can take a few days.
2. **Make the CRM's Meta app a Tech Provider**: developers.facebook.com > My Apps > the CRM app >
   follow the "Become a Tech Provider" steps (App Review for `whatsapp_business_management` and
   `whatsapp_business_messaging`, then the app goes Live).
3. **Create an Embedded Signup configuration**: in the app, Facebook Login for Business >
   Configurations > Create. Choose the WhatsApp Embedded Signup template. Copy its
   **Configuration ID**.
4. **Allow the CRM's address**: Facebook Login for Business > Settings > Allowed domains for the
   JavaScript SDK: add `https://soft.omnixglobalai.com`.
5. **Webhook fields**: App Dashboard > WhatsApp > Configuration > Webhook fields: subscribe to
   `account_update`, `history`, `smb_app_state_sync` and `smb_message_echoes` (next to
   `messages`).
6. In the CRM: **Settings > WhatsApp > step 1**, paste the Configuration ID and save.

## Part B: for each consultant (about 5 minutes, with their phone)

1. On the phone: update the WhatsApp Business app (version 2.24.17 or newer) and keep it open.
2. In the CRM: **Settings > WhatsApp > Consultants' WhatsApp Business app numbers > Link a phone**.
3. Type a name (for example "Sara's phone"), choose the consultant, click **Link with Meta**.
4. In Meta's window choose **Connect your existing WhatsApp Business app**, then scan the QR code
   with the phone and agree to **share chat history**.
5. The CRM then asks Meta for the contacts and past chats. Progress shows under the number. Meta
   only allows this within 24 hours of linking.

## Good to know

- Group chats and calls are not copied. Photos and files from before linking only come across for
  the last 14 days.
- Broadcast lists stop working in the app. WhatsApp for Windows gets unlinked (WhatsApp Web and
  the Mac app can be linked again).
- If the phone app isn't opened for about 14 days, Meta disconnects it; the CRM shows the number in
  red and it has to be linked again.
- From a phone chat in the CRM, **Continue on <main number>** moves the customer to the main
  number, where the 24-hour rule applies (usually an approved template first).
- **Chats older than 6 months:** on the phone open the chat, tap More > **Export chat** (choose
  "Attach media" for photos) and send the file to yourself. In the CRM open that chat, and in the
  contact panel click **Import older messages**. Messages already in the chat are skipped, so it
  is safe to import the same file twice.
- First test with one number: Meta doesn't list the UAE as supported or excluded.
