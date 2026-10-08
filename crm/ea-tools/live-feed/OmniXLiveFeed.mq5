//+------------------------------------------------------------------+
//| OmniX Live Feed                                                    |
//| Sends this account's balance, open trades and recent closed deals  |
//| to the CRM so clients see our trading live on their dashboard.     |
//| It never opens, changes or closes a trade.                         |
//|                                                                    |
//| Set-up (docs/integrations/mt5-live-feed.md):                       |
//|  1. CRM > Store settings > Live trading feeds > Add feed; copy the |
//|     token (omxf_...).                                              |
//|  2. MT5 > Tools > Options > Expert Advisors > tick "Allow          |
//|     WebRequest for listed URL" and add the CRM address.            |
//|  3. Attach this EA to any one chart and paste the token.           |
//+------------------------------------------------------------------+
#property copyright "OmniX Global Ai LLC"
#property version   "1.00"
#property description "Shares this account's live trading with the OmniX client portal. Read-only."

input string CrmUrl          = "https://soft.omnixglobalai.com"; // CRM address
input string FeedToken       = "";                              // Feed token (omxf_...)
input int    IntervalSeconds = 5;                               // Send every (seconds)
input int    MaxDeals        = 100;                             // Closed deals to show (max 100)
input int    DealHistoryDays = 30;                              // Look back for closed deals (days)

string g_url;
int    g_failures = 0;

int OnInit()
  {
   if(StringFind(FeedToken, "omxf_") != 0)
     {
      Alert("OmniX Live Feed: paste the feed token from the CRM (it starts with omxf_).");
      return(INIT_PARAMETERS_INCORRECT);
     }
   string base = CrmUrl;
   while(StringLen(base) > 0 && StringSubstr(base, StringLen(base) - 1) == "/")
      base = StringSubstr(base, 0, StringLen(base) - 1);
   g_url = base + "/api/v1/live-feed/push";
   EventSetTimer(MathMax(2, IntervalSeconds));
   Send();
   return(INIT_SUCCEEDED);
  }

void OnDeinit(const int reason) { EventKillTimer(); }

void OnTimer() { Send(); }

//--- JSON helpers -----------------------------------------------------
string Esc(string s)
  {
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   StringReplace(s, "\t", " ");
   return s;
  }

string Str(string s) { return "\"" + Esc(s) + "\""; }

string Num(double v, int digits = 2)
  {
   if(!MathIsValidNumber(v)) v = 0;
   return DoubleToString(v, digits);
  }

// Broker server time -> ISO 8601 UTC. The server's offset is rounded to whole quarter hours.
string IsoUtc(datetime serverTime)
  {
   long offset = (long)(TimeTradeServer() - TimeGMT());
   offset = (long)MathRound(offset / 900.0) * 900;
   datetime t = (datetime)((long)serverTime - offset);
   MqlDateTime d;
   TimeToStruct(t, d);
   return StringFormat("%04d-%02d-%02dT%02d:%02d:%02dZ", d.year, d.mon, d.day, d.hour, d.min, d.sec);
  }

int PriceDigits(string symbol)
  {
   long digits = 5;
   if(!SymbolInfoInteger(symbol, SYMBOL_DIGITS, digits)) digits = 5;
   return (int)digits;
  }

//--- snapshot ----------------------------------------------------------
string AccountJson()
  {
   return "{\"login\":" + Str(IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))) +
          ",\"server\":" + Str(AccountInfoString(ACCOUNT_SERVER)) +
          ",\"company\":" + Str(AccountInfoString(ACCOUNT_COMPANY)) +
          ",\"currency\":" + Str(AccountInfoString(ACCOUNT_CURRENCY)) +
          ",\"leverage\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LEVERAGE)) +
          ",\"balance\":" + Num(AccountInfoDouble(ACCOUNT_BALANCE)) +
          ",\"equity\":" + Num(AccountInfoDouble(ACCOUNT_EQUITY)) +
          ",\"margin\":" + Num(AccountInfoDouble(ACCOUNT_MARGIN)) +
          ",\"freeMargin\":" + Num(AccountInfoDouble(ACCOUNT_MARGIN_FREE)) +
          ",\"profit\":" + Num(AccountInfoDouble(ACCOUNT_PROFIT)) + "}";
  }

string PositionsJson()
  {
   string out = "";
   int n = MathMin(PositionsTotal(), 500);
   int added = 0;
   for(int i = 0; i < PositionsTotal() && added < n; i++)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      string symbol = PositionGetString(POSITION_SYMBOL);
      int digits = PriceDigits(symbol);
      long type = PositionGetInteger(POSITION_TYPE);
      double sl = PositionGetDouble(POSITION_SL);
      double tp = PositionGetDouble(POSITION_TP);
      string item = "{\"ticket\":" + Str(IntegerToString((long)ticket)) +
                    ",\"symbol\":" + Str(symbol) +
                    ",\"type\":" + Str(type == POSITION_TYPE_BUY ? "buy" : "sell") +
                    ",\"volume\":" + Num(PositionGetDouble(POSITION_VOLUME)) +
                    ",\"openPrice\":" + Num(PositionGetDouble(POSITION_PRICE_OPEN), digits) +
                    ",\"currentPrice\":" + Num(PositionGetDouble(POSITION_PRICE_CURRENT), digits) +
                    (sl > 0 ? ",\"sl\":" + Num(sl, digits) : "") +
                    (tp > 0 ? ",\"tp\":" + Num(tp, digits) : "") +
                    ",\"profit\":" + Num(PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP)) +
                    ",\"openTime\":" + Str(IsoUtc((datetime)PositionGetInteger(POSITION_TIME))) + "}";
      out += (added > 0 ? "," : "") + item;
      added++;
     }
   return "[" + out + "]";
  }

// Closing deals, newest first. A deal that closes a buy is a sell, so we show the position's side.
string DealsJson()
  {
   string out = "";
   int limit = MathMax(0, MathMin(MaxDeals, 100));
   if(limit == 0 || !HistorySelect(TimeCurrent() - (datetime)DealHistoryDays * 86400, TimeCurrent() + 86400))
      return "[]";
   int added = 0;
   for(int i = HistoryDealsTotal() - 1; i >= 0 && added < limit; i--)
     {
      ulong ticket = HistoryDealGetTicket(i);
      if(ticket == 0) continue;
      long entry = HistoryDealGetInteger(ticket, DEAL_ENTRY);
      if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_OUT_BY) continue;
      long type = HistoryDealGetInteger(ticket, DEAL_TYPE);
      if(type != DEAL_TYPE_BUY && type != DEAL_TYPE_SELL) continue;
      string symbol = HistoryDealGetString(ticket, DEAL_SYMBOL);
      double profit = HistoryDealGetDouble(ticket, DEAL_PROFIT) +
                      HistoryDealGetDouble(ticket, DEAL_SWAP) +
                      HistoryDealGetDouble(ticket, DEAL_COMMISSION);
      string item = "{\"ticket\":" + Str(IntegerToString((long)ticket)) +
                    ",\"symbol\":" + Str(symbol) +
                    ",\"type\":" + Str(type == DEAL_TYPE_SELL ? "buy" : "sell") +
                    ",\"volume\":" + Num(HistoryDealGetDouble(ticket, DEAL_VOLUME)) +
                    ",\"price\":" + Num(HistoryDealGetDouble(ticket, DEAL_PRICE), PriceDigits(symbol)) +
                    ",\"profit\":" + Num(profit) +
                    ",\"time\":" + Str(IsoUtc((datetime)HistoryDealGetInteger(ticket, DEAL_TIME))) + "}";
      out += (added > 0 ? "," : "") + item;
      added++;
     }
   return "[" + out + "]";
  }

void Send()
  {
   string body = "{\"account\":" + AccountJson() +
                 ",\"positions\":" + PositionsJson() +
                 ",\"deals\":" + DealsJson() + "}";
   char data[];
   int len = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8);
   if(len > 0) ArrayResize(data, len - 1); // drop the trailing zero
   char result[];
   string resultHeaders;
   string headers = "Content-Type: application/json\r\nAuthorization: Bearer " + FeedToken + "\r\n";
   ResetLastError();
   int code = WebRequest("POST", g_url, headers, 10000, data, result, resultHeaders);
   if(code == 204 || code == 200)
     {
      if(g_failures > 0) Print("OmniX Live Feed: connected again.");
      g_failures = 0;
      return;
     }
   g_failures++;
   // Say it once, then every 60 failures, so the journal does not fill up.
   if(g_failures != 1 && g_failures % 60 != 0) return;
   if(code == -1 && GetLastError() == 4014)
      Print("OmniX Live Feed: add ", CrmUrl, " under Tools > Options > Expert Advisors > Allow WebRequest.");
   else if(code == 401)
      Print("OmniX Live Feed: the CRM did not accept the token. Check it, or make a new feed.");
   else
      Print("OmniX Live Feed: could not send (", code, ", error ", GetLastError(), "): ",
            CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8));
  }
//+------------------------------------------------------------------+
