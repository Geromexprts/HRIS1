import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase'
import { companyHolidayMap } from '@/lib/holidays'

// GET /api/admin/payslips/hours?employee_id=X&from=YYYY-MM-DD&to=YYYY-MM-DD
// Returns hours worked and PTO balance snapshot for the create-payslip form
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (session.user.role !== 'admin') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { searchParams } = new URL(req.url)
  const employeeId = searchParams.get('employee_id')
  const from = searchParams.get('from')
  const to = searchParams.get('to')

  if (!employeeId || !from || !to) {
    return NextResponse.json({ error: 'employee_id, from, and to are required.' }, { status: 400 })
  }

  const [{ data: timeEntries }, { data: ptoBalance }, { data: emp }, { data: otRequests }] = await Promise.all([
    supabaseAdmin
      .from('time_entries')
      .select('date, total_hours')
      .eq('employee_id', employeeId)
      .gte('date', from)
      .lte('date', to)
      .not('total_hours', 'is', null),
    supabaseAdmin
      .from('pto_balances')
      .select('current_balance')
      .eq('employee_id', employeeId)
      .single(),
    supabaseAdmin
      .from('employees')
      .select('pto_policy, employment_type, shift_schedule')
      .eq('id', employeeId)
      .single(),
    supabaseAdmin
      .from('ot_requests')
      .select('date, ot_hours')
      .eq('employee_id', employeeId)
      .eq('status', 'approved')
      .gte('date', from)
      .lte('date', to),
  ])

  const isHourly = emp?.employment_type === 'hourly'
  let hoursWorked: number

  if (isHourly) {
    hoursWorked = (timeEntries ?? []).reduce((sum, e) => sum + (e.total_hours ?? 0), 0)
  } else {
    // Salaried: cap each day at 8h + approved OT; holidays with no entry = 8h
    const approvedOtByDate: Record<string, number> = {}
    for (const r of otRequests ?? []) {
      approvedOtByDate[r.date] = (approvedOtByDate[r.date] ?? 0) + (r.ot_hours ?? 0)
    }
    hoursWorked = (timeEntries ?? []).reduce((sum, e) => {
      const capped = Math.min(e.total_hours ?? 0, 8)
      return sum + capped + (approvedOtByDate[e.date] ?? 0)
    }, 0)
    // Add 8h for company holidays with no entry that fall on scheduled work days
    const entryDates = new Set((timeEntries ?? []).map(e => e.date))
    const schedule = emp?.shift_schedule ?? null
    const DAY_ABBR: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }
    function parseScheduleDays(s: string | null): Set<number> {
      if (!s) return new Set([1, 2, 3, 4, 5])
      const clean = s.toLowerCase().replace(/[^a-z]/g, ' ').trim()
      const parts = clean.split(/\s+/)
      const start = DAY_ABBR[parts[0]?.slice(0, 3)]
      const end = DAY_ABBR[parts[parts.length - 1]?.slice(0, 3)]
      if (start === undefined || end === undefined) return new Set([1, 2, 3, 4, 5])
      const days = new Set<number>()
      if (start <= end) { for (let d = start; d <= end; d++) days.add(d) }
      else { for (let d = start; d <= 6; d++) days.add(d); for (let d = 0; d <= end; d++) days.add(d) }
      return days
    }
    const scheduleDays = parseScheduleDays(schedule)
    const current = new Date(from + 'T12:00:00')
    const end = new Date(to + 'T12:00:00')
    const years = new Set<number>()
    while (current <= end) { years.add(current.getFullYear()); current.setDate(current.getDate() + 1) }
    const hMap: Record<string, string> = {}
    for (const y of years) Object.assign(hMap, companyHolidayMap(y))
    const todayLA = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date())
    const cur2 = new Date(from + 'T12:00:00')
    while (cur2 <= end) {
      const dateStr = cur2.toISOString().split('T')[0]
      if (dateStr <= todayLA && !entryDates.has(dateStr) && hMap[dateStr] && scheduleDays.has(cur2.getDay())) {
        hoursWorked += 8
      }
      cur2.setDate(cur2.getDate() + 1)
    }
  }

  let ptoBalanceValue: number | null = null
  let ptoUnit = 'days'

  if (emp?.pto_policy === 'placed_staff') {
    // For placed staff, compute from placed_staff_pto
    const { data: psRecord } = await supabaseAdmin
      .from('placed_staff_pto')
      .select('client_start_date, is_floating, manual_adjustment_hours')
      .eq('employee_id', employeeId)
      .single()

    if (psRecord?.client_start_date && !psRecord.is_floating) {
      const { data: tenureEntries } = await supabaseAdmin
        .from('time_entries')
        .select('total_hours')
        .eq('employee_id', employeeId)
        .gte('date', psRecord.client_start_date)
        .not('total_hours', 'is', null)

      const tenureHours = (tenureEntries ?? []).reduce((s, e) => s + (e.total_hours ?? 0), 0)
      const earned = Math.round(tenureHours * 0.03846 * 100) / 100
      ptoBalanceValue = Math.max(0, earned + (psRecord.manual_adjustment_hours ?? 0))
      ptoUnit = 'hrs'
    }
  } else {
    ptoBalanceValue = ptoBalance?.current_balance ?? null
    ptoUnit = 'days'
  }

  return NextResponse.json({
    hours_worked: Math.round(hoursWorked * 100) / 100,
    pto_balance: ptoBalanceValue,
    pto_unit: ptoUnit,
  })
}
