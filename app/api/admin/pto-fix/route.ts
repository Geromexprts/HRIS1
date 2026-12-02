import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase'

// One-time PTO balance correction endpoint — DELETE AFTER USE
export async function POST() {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (session.user.role !== 'admin') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const results: Record<string, unknown> = {}

  // Helper: fetch employee id by name
  async function findEmployee(name: string) {
    const { data } = await supabaseAdmin.from('employees').select('id, name').ilike('name', `%${name}%`).limit(3)
    return data ?? []
  }

  // 1. Jacqueline → balance = 0
  const jacq = await findEmployee('Jacqueline')
  for (const emp of jacq) {
    const { error } = await supabaseAdmin.from('pto_balances').update({ current_balance: 0 }).eq('employee_id', emp.id)
    results[emp.name] = error ? error.message : 'balance set to 0'
  }

  // 2. Marie Molina → balance = 0
  const marie = await findEmployee('Marie Molina')
  for (const emp of marie) {
    const { error } = await supabaseAdmin.from('pto_balances').update({ current_balance: 0 }).eq('employee_id', emp.id)
    results[emp.name] = error ? error.message : 'balance set to 0'
  }

  // 3. Ren Ormenita → balance = 3, add Mar 25 and May 20 as used days
  const ren = await findEmployee('Ren Ormenita')
  for (const emp of ren) {
    const { data: ptoBal } = await supabaseAdmin.from('pto_balances').select('accrual_history').eq('employee_id', emp.id).single()
    const history: { date: string; type: string; days: number; note: string }[] = ptoBal?.accrual_history ?? []
    const updatedHistory = [
      ...history,
      { date: '2026-03-25', type: 'used', days: -1, note: 'PTO used (manual correction)' },
      { date: '2026-05-20', type: 'used', days: -1, note: 'PTO used (manual correction)' },
    ]
    const { error } = await supabaseAdmin.from('pto_balances').update({ current_balance: 3, accrual_history: updatedHistory }).eq('employee_id', emp.id)
    results[emp.name] = error ? error.message : 'balance set to 3, added Mar 25 + May 20 deductions'
  }

  // 4. Gaea Bombeo-Manalang → balance - 1, add Apr 3 as used day
  const gaea = await findEmployee('Gaea Bombeo')
  for (const emp of gaea) {
    const { data: ptoBal } = await supabaseAdmin.from('pto_balances').select('current_balance, accrual_history').eq('employee_id', emp.id).single()
    const currentBalance = ptoBal?.current_balance ?? 0
    const history: { date: string; type: string; days: number; note: string }[] = ptoBal?.accrual_history ?? []
    const updatedHistory = [
      ...history,
      { date: '2026-04-03', type: 'used', days: -1, note: 'PTO used (manual correction)' },
    ]
    const { error } = await supabaseAdmin.from('pto_balances').update({ current_balance: currentBalance - 1, accrual_history: updatedHistory }).eq('employee_id', emp.id)
    results[emp.name] = error ? error.message : `balance ${currentBalance} → ${currentBalance - 1}, added Apr 3 deduction`
  }

  return NextResponse.json({ ok: true, results })
}
