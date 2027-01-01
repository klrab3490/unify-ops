export type BankCashJournalType = "bank" | "cash";

export interface BankCashAccount {
  id: number;
  name: string;
  code: string | null;
  type: BankCashJournalType;
  currency: string | null;
  account_id: number | null;
  account_name: string | null;
  bank_account: string | null;
  /** On the journal's own bank/cash account. */
  statement_balance: number;
  /** Registered payments not yet matched to a bank statement line. */
  outstanding_balance: number;
  current_balance: number;
  balance_in_journal_currency: number | null;
  last_transaction_date: string | null;
}

export interface BankCashAccountsResponse {
  currency: string;
  accounts: BankCashAccount[];
  totals: { bank: number; cash: number; all: number };
}

export interface BankCashLedgerLine {
  id: number;
  date: string;
  move_id: number | null;
  move_name: string;
  journal_id: number | null;
  journal_name: string | null;
  journal_type: BankCashJournalType | null;
  partner_id: number | null;
  partner_name: string | null;
  counterpart: string | null;
  label: string | null;
  reference: string | null;
  payment_name: string | null;
  money_in: number;
  money_out: number;
  amount_currency: number | null;
  currency: string | null;
  balance: number;
  on_statement: boolean;
}

export interface BankCashLedgerResponse {
  currency: string;
  period_label: string;
  date_from: string | null;
  date_to: string | null;
  journals: { id: number; name: string; type: BankCashJournalType }[];
  summary: {
    opening_balance: number;
    total_in: number;
    total_out: number;
    net_change: number;
    closing_balance: number;
    transactions: number;
    incoming_count: number;
    outgoing_count: number;
    not_on_statement_count: number;
    partners: number;
  };
  lines: BankCashLedgerLine[];
}
