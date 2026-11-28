# WhatsApp setup and testing

## Send a report manually

1. Open [Kirana AI](http://127.0.0.1:5173) and choose **Send Today's Report to WhatsApp**.
2. Review the actual message for the configured recipient and tick the confirmation box. The app refreshes the preview if the data or delivery route changes.
3. Send when the app shows **Ready to Send**. Automatic mode uses free-form text during the recipient's verified 24-hour window, or an approved report template outside it.
4. Check the status in the report dialog. **Accepted by Meta** means the API returned a message ID. **Sent**, **Delivered**, and **Read** come from signed Meta callbacks. **Awaiting delivery evidence** can follow a network timeout. Check the recipient before attempting another send.

The preview always uses the LIVE database. An empty sales history produces a sales-unavailable report. A closed day with no sales is reported as confirmed zero. Manual sending runs independently of the daily schedule.

## Verify the Meta callback

The current HTTPS callback is [the Kirana AI webhook](https://alpha-rebel-knowing-troy.trycloudflare.com/webhooks/whatsapp). This is a temporary Cloudflare URL and may change on restart. Only GET and POST on the webhook path are public. Keep the website and backend on localhost.

1. In **Meta App Dashboard → WhatsApp → API Setup**, check that the configured recipient is verified in the test number's **To** list.
2. Open **WhatsApp → Configuration → Webhook** for the same app. Edit the callback URL and paste the exact `WHATSAPP_VERIFY_TOKEN` from the local `backend/.env` into the Dashboard's **Verify Token** field. Click **Verify and Save**.
3. Open **Webhook fields → Manage** and subscribe to **messages**. Check that the app is subscribed to the configured WhatsApp Business Account. This field carries inbound text, audio, photos and delivery callbacks.
4. From the verified recipient, send **Hi** to the Meta test number **+1 555-177-1921**, then refresh the report preview. A newly received signed event opens the text route in Kirana AI.
5. Send one reviewed report and wait for signed delivery evidence. Reply with a business question, voice note, or supplier bill photo for additional authorized tests. Bill images require the specific **Confirm** button for the pending bill.

The developer overview also has Meta's approved `hello_world` test template for connectivity testing. It carries no shop report. Sending it requires confirmation and an allowlisted recipient.

If the existing tunnel stops, start it alongside the app with `cloudflared tunnel --url http://127.0.0.1:3001`. Replace the callback URL and repeat verification in Meta. The tunnel does not make the website available remotely.

## Submit report templates for approval

In **WhatsApp Manager → Message templates → Create template**, choose **Utility** if available for your use case. Use a text-only body and five positional placeholders in this order.

| Template | Language | Body |
| --- | --- | --- |
| `kirana_daily_report_en` | English, `en` or `en_US` | `Shop report for {{1}}. Sales: {{2}}. Best sellers: {{3}}. Purchases: {{4}}. Stock to check: {{5}}. This is your Kirana AI daily report.` |
| `kirana_daily_report_hi` | Hindi, `hi` | `दुकान रिपोर्ट {{1}} के लिए। बिक्री: {{2}}। सबसे अधिक बिक्री: {{3}}। खरीद: {{4}}। जाँचने वाला स्टॉक: {{5}}। यह आपकी Kirana AI दैनिक रिपोर्ट है।` |
| `kirana_daily_report_mr` | Marathi, `mr` | `दुकान अहवाल {{1}} साठी. विक्री: {{2}}. सर्वाधिक विक्री: {{3}}. खरेदी: {{4}}. तपासायचा साठा: {{5}}. हा तुमचा Kirana AI दैनिक अहवाल आहे.` |
| `kirana_daily_report_gu` | Gujarati, `gu` | `દુકાન રિપોર્ટ {{1}} માટે. વેચાણ: {{2}}. સૌથી વધુ વેચાણ: {{3}}. ખરીદી: {{4}}. તપાસવાનો સ્ટોક: {{5}}. આ તમારો Kirana AI દૈનિક રિપોર્ટ છે.` |

For regional templates, use a fixed phrase before the first variable if Meta's editor requires it. Supply sample values for the business date, product-wise sales and completeness, best sellers, purchase quantities and costs, and low or unsold stock. Submit and wait for **Approved**. The app checks the approved category, template name, language and body before preview or send. If your account does not offer a language or approval fails, use free-form reporting in that language during the verified customer-service window.

## Configuration and evidence

- `npm run verify-env` checks the configured public integrations using server-side credentials.
- Meta Graph v25.0 confirmed the configured test phone and its membership in the configured account. The account lists one subscription to a different Meta app. The WhatsApp token and app secret were verified together for **Kirana Assistant**, app ID ending **3814**. Meta reports no WhatsApp callback or messages field on that app. Configure **Kirana Assistant** in the Dashboard and connect that same app to the configured business account. None of the four report templates were approved.
- Local functional tests verify the challenge, signature, sender filtering, deduplication, acceptance, and signed status transitions. The reachable public callback returned HTTP 403 without a valid challenge. Public inventory and health routes returned HTTP 403.
- Keep `ENABLE_DAILY_REPORTS=false` until a live delivery is verified and scheduling is explicitly approved. The opt-in schedule defaults to 21:00 Asia/Kolkata and needs the backend running at that time. Meta may charge for production messages. Review its pricing before enabling scheduled sends.

See [Meta WhatsApp Cloud API](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview) and [Meta's message template reference](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/message_templates/).
