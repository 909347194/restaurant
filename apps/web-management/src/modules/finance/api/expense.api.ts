import type {
  CreateExpenseInput,
  Expense,
  ExpenseList,
  ListExpensesQuery,
  UpdateExpenseInput,
} from '@restaurant/shared'
import { http } from '@/api/http'

/** 期间费用（直接归属门店）：总部财务与超管录入，按费用归属日落区间。 */
export const expenseApi = {
  list: (query: ListExpensesQuery) => http.get<ExpenseList>('/expenses', { params: query }),
  create: (body: CreateExpenseInput) => http.post<Expense>('/expenses', body),
  update: (id: string, body: UpdateExpenseInput) => http.patch<Expense>(`/expenses/${id}`, body),
  remove: (id: string) => http.delete<{ ok: boolean }>(`/expenses/${id}`),
}
