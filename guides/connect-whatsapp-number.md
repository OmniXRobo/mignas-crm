# Connect a WhatsApp number to the CRM

About 15 minutes, on a computer. Do this after the CRM is live on its own domain. In these steps, `crm.yourcompany.com` means the company's staff address and "the CRM" means its Meta app, named after the company's CRM.

**If the number is already used by another tool (for example Respond.io, WATI or Interakt):** don't delete the number or the WhatsApp channel inside that tool, before or after. The CRM connects next to it. Deleting it there can disconnect the number from WhatsApp for everyone. Let that subscription end on its own once the team has moved over.

## Part 0: check the number is in the company's own Meta account

1. Open **business.facebook.com/settings** and sign in with the Facebook account that manages the company's business.
2. On the left, click **Accounts**, then **WhatsApp accounts**.
3. Click the company's WhatsApp account. Check that the number is listed under its phone numbers.
4. If the account or the number is missing, stop here and take a screenshot. The number may belong to the old tool's Meta account, which needs different steps (see `crm/docs/MIGRATION_RESPONDIO.md`, "Path B").

## Part A: make the CRM's Meta app

1. Open **developers.facebook.com** and sign in with the same Facebook account.
2. Click **My Apps** (top right), then **Create App**.
3. App name: the CRM's name (for example **Your Company CRM**). Click **Next**.
4. Use case: choose **Connect with customers through WhatsApp**. Click **Next**.
5. Business portfolio: choose the company. Click **Next**, then **Create app**.
6. On the left, click **App settings**, then **Basic**.
7. In **Privacy policy URL**, type `https://crm.yourcompany.com/privacy` (the CRM serves this page). In **Category**, choose **Business and pages**. Click **Save changes**.
8. Keep this page open. You need **App ID** and **App Secret** (click **Show** next to App Secret) in Part C.

## Part B: make the CRM's access key (permanent token)

9. In a new tab, open **business.facebook.com/settings**.
10. On the left, click **Users**, then **System users**.
11. Click **Add**. Name: **CRM**. Role: **Admin**. Click **Create system user**.
12. Click **Assign assets**. Choose **Apps**, tick the CRM app, switch on **Full control**, and click **Assign**.
13. Click **Assign assets** again. Choose **WhatsApp accounts**, tick the company's WhatsApp account, switch on **Full control**, and click **Assign**.
14. Click **Generate new token**. App: the CRM app. Expiry: **Never**.
15. Tick **whatsapp_business_messaging** and **whatsapp_business_management**. Click **Generate token**.
16. Click **Copy**, and paste the token into a Notepad file for now. Meta shows it only once. Never paste it into a chat.

## Part C: put it into the CRM

17. Sign in to **crm.yourcompany.com** as the Founder, click **Settings**, then **WhatsApp connection**.
18. Under **1. Your Meta app**, paste the **App ID** and **App Secret** from step 8. Click **Save app**.
19. Under **2. Paste these into Meta**, you now see a **Callback URL** and a **Verify token**. Keep this tab open.
20. Back in the Meta app tab, click **Use cases** on the left, then **Customize** next to WhatsApp, then **Configuration**.
21. Under **Webhook**, click **Edit**. Paste the CRM's **Callback URL** and **Verify token**. Click **Verify and save**.
22. In the webhook fields list below it, click **Subscribe** next to **messages**, **calls** and **message_template_status_update**.
23. Find the two numbers the CRM needs. Open **business.facebook.com/wa/manage**, click **Phone numbers**, then click the number. Copy the **Phone number ID**. The **WhatsApp Business Account ID** is shown at the top of WhatsApp Manager, under the account name. (Both also appear in the Meta app under WhatsApp > **API Setup**.)
24. Back in the CRM, under **3. Your WhatsApp number**, click **Add number** (or **Edit number** if the number is already listed because old chats were imported first).
25. Name: for example **Customer care**. Paste the **WhatsApp Business Account ID**, the **Phone number ID**, and the **Access token** from step 16. Click **Save and check**.
26. In the Meta app, at the top of the page, switch **App mode** from **Development** to **Live**.
27. In the CRM, click **Check again**. All three lines should show a green tick, with "Connected. New WhatsApp messages now reach" and the CRM's name.
28. Send a WhatsApp message to the number from your own phone. It should appear in **Chats** within a few seconds.
29. Delete the Notepad file from step 16.

If any line shows a red cross, or Meta shows an error, take a screenshot and give it to Claude.
