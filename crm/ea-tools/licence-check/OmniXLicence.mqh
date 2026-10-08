//+------------------------------------------------------------------+
//| OmniXLicence.mqh: licence check for OmniX EAs                      |
//| (docs/integrations/licence-check.md)                               |
//|                                                                    |
//| In the EA:                                                         |
//|   #include "OmniXLicence.mqh"                                      |
//|   input string LicenceKey = "";        // Licence key (OMX-...)    |
//|   int OnInit()                                                     |
//|     {                                                              |
//|      if(!OmniXLicenceStart(LicenceKey, "your-ea-slug"))            |
//|         return(INIT_FAILED);                                       |
//|      ...                                                           |
//|     }                                                              |
//|   void OnTimer() { OmniXLicenceTimer(); ... }                      |
//|   void OnTick()  { if(!OmniXLicenceOk()) return; ... }             |
//|                                                                    |
//| The input must be called LicenceKey so the OmniX server agent can  |
//| fill it in (config "licenceInput").                                |
//| The slug is the EA's short code in CRM > Store > EAs.              |
//| Add the CRM address under Tools > Options > Expert Advisors >      |
//| Allow WebRequest. If the CRM cannot be reached the EA keeps        |
//| running for OMNIX_GRACE_HOURS after the last good answer.          |
//+------------------------------------------------------------------+

#ifndef OMNIX_CRM_URL
#define OMNIX_CRM_URL "https://soft.omnixglobalai.com"
#endif
#ifndef OMNIX_CHECK_HOURS
#define OMNIX_CHECK_HOURS 4
#endif
#ifndef OMNIX_GRACE_HOURS
#define OMNIX_GRACE_HOURS 24
#endif

string   g_omxKey = "";
string   g_omxProduct = "";
bool     g_omxValid = false;
datetime g_omxLastGood = 0;
datetime g_omxLastTry = 0;

// Reads "field":"value" or "field":true/false from the CRM's small JSON answer.
string OmniXJsonField(const string json, const string field)
  {
   string tag = "\"" + field + "\":";
   int at = StringFind(json, tag);
   if(at < 0) return "";
   at += StringLen(tag);
   if(StringSubstr(json, at, 1) == "\"")
     {
      int end = at + 1;
      while(end < StringLen(json))
        {
         string c = StringSubstr(json, end, 1);
         if(c == "\\") { end += 2; continue; }
         if(c == "\"") break;
         end++;
        }
      string v = StringSubstr(json, at + 1, end - at - 1);
      StringReplace(v, "\\\"", "\"");
      StringReplace(v, "\\\\", "\\");
      return v;
     }
   int stop = at;
   while(stop < StringLen(json) && StringFind(",}", StringSubstr(json, stop, 1)) < 0) stop++;
   return StringSubstr(json, at, stop - at);
  }

// 1 = valid, 0 = refused (message in reason), -1 = CRM not reachable.
int OmniXLicenceAsk(string &reason)
  {
   string key = g_omxKey;
   StringReplace(key, "\"", "");
   StringReplace(key, "\\", "");
   string body = "{\"key\":\"" + key + "\",\"account\":\"" +
                 IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "\"" +
                 (g_omxProduct != "" ? ",\"product\":\"" + g_omxProduct + "\"" : "") + "}";
   char data[], result[];
   int len = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8);
   if(len > 0) ArrayResize(data, len - 1);
   string headers;
   ResetLastError();
   int code = WebRequest("POST", OMNIX_CRM_URL + "/api/v1/licences/check",
                         "Content-Type: application/json\r\n", 10000, data, result, headers);
   if(code == -1)
     {
      reason = GetLastError() == 4014
               ? "Add " + OMNIX_CRM_URL + " under Tools > Options > Expert Advisors > Allow WebRequest."
               : "The licence server could not be reached.";
      return -1;
     }
   if(code != 200) { reason = "The licence server answered " + IntegerToString(code) + "."; return -1; }
   string json = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   if(OmniXJsonField(json, "valid") == "true") return 1;
   reason = OmniXJsonField(json, "message");
   if(reason == "") reason = "This licence key is not valid.";
   return 0;
  }

bool OmniXLicenceRefresh()
  {
   g_omxLastTry = TimeCurrent();
   string reason;
   int r = OmniXLicenceAsk(reason);
   if(r == 1)
     {
      g_omxValid = true;
      g_omxLastGood = TimeLocal();
      return true;
     }
   if(r == 0)
     {
      g_omxValid = false;
      Alert(MQLInfoString(MQL_PROGRAM_NAME), ": ", reason);
      return false;
     }
   // Network trouble: keep going inside the grace period.
   Print(MQLInfoString(MQL_PROGRAM_NAME), ": ", reason);
   if(g_omxLastGood > 0 && TimeLocal() - g_omxLastGood < OMNIX_GRACE_HOURS * 3600) return g_omxValid;
   g_omxValid = false;
   Alert(MQLInfoString(MQL_PROGRAM_NAME), ": ", reason);
   return false;
  }

bool OmniXLicenceStart(const string key, const string product)
  {
   g_omxKey = key;
   StringTrimLeft(g_omxKey);
   StringTrimRight(g_omxKey);
   g_omxProduct = product;
   if(g_omxKey == "")
     {
      Alert(MQLInfoString(MQL_PROGRAM_NAME), ": paste your licence key from the OmniX client portal.");
      return false;
     }
   EventSetTimer(60);
   return OmniXLicenceRefresh();
  }

void OmniXLicenceTimer()
  {
   // Check again every few hours, or every 5 minutes while the last try failed.
   int wait = g_omxValid ? OMNIX_CHECK_HOURS * 3600 : 300;
   if(TimeLocal() - g_omxLastGood >= wait && TimeCurrent() - g_omxLastTry >= 300)
     {
      if(!OmniXLicenceRefresh() && !g_omxValid)
         ExpertRemove();
     }
  }

bool OmniXLicenceOk() { return g_omxValid; }
//+------------------------------------------------------------------+
