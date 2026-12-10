import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { redirect } from 'next/navigation'
import { supabaseAdmin } from '@/lib/supabase'
import { laPeriodBounds } from '@/lib/dates'
import { PayrollView } from '@/components/PayrollView'
import { computeAccrualUpdates, type AccrualEvent } from '@/lib/pto'
import { companyHolidayMap } from '@/lib/holidays'

export default async function PayrollPage() {
  const session = await getServerSession(authOptions)
  if (!session?.user) redirect('/login')
  if (session.user.role !== 'admin') redirect('/dashboard')

  const { periodStart, periodEnd } = laPeriodBounds()
  const periodLabel = `${periodStart} → ${periodEnd}`

  const [
    { data: employees },
    { data: entries },
    { data: leaveRequests },
    { data: ptoBalances },
    { data: deductions },
    { data: approvedOtRows },
    { data: allTagOverrides },
  ] = await Promise.all([
    supabaseAdmin
      .from('employees')
      .select('id, name, work_email, office_location, monthly_salary, hourly_rate, employment_type, employment_end_date, approver_id, employment_start_date, shift_schedule')
      .eq('status', 'active')
      .order('name'),
    supabaseAdmin
      .from('time_entries')
      .select('employee_id, total_hours, date')
      .gte('date', periodStart)
      .lte('date', periodEnd)
      .not('total_hours', 'is', null),
    supabaseAdmin
      .from('leave_requests')
      .select('employee_id, days_requested, leave_type')
      .eq('status', 'approved')
      .gte('start_date', periodStart)
      .lte('end_date', periodEnd),
    supabaseAdmin
      .from('pto_balances')
      .select('employee_id, current_balance, last_accrual_date, accrual_history'),
    supabaseAdmin
      .from('payroll_deductions')
      .select('employee_id, pto_days_used, shortfall_days, shortfall_deduction, net_pay, intake_booking_incentive, google_review_incentive, performance_incentive, referral_incentive, reimbursements, approved_ot_hours, paid_pto_days, unpaid_pto_days')
      .eq('pay_period_start', periodStart),
    supabaseAdmin
      .from('ot_requests')
      .select('employee_id, ot_hours')
      .eq('status', 'approved')
      .gte('date', periodStart)
      .lte('date', periodEnd),
    supabaseAdmin
      .from('day_tag_overrides')
      .select('employee_id, date, tag')
      .gte('date', periodStart)
      .lte('date', periodEnd),
  ])

  // Run PTO accrual for all active employees before computing payroll
  const ptoMap: Record<string, number> = {}
  const ptoByEmployee = Object.fromEntries((ptoBalances ?? []).map(p => [p.employee_id, p]))

  for (const emp of employees ?? []) {
    const pto = ptoByEmployee[emp.id]
    const startDate = (emp as { employment_start_date?: string | null }).employment_start_date

    if (startDate) {
      const result = computeAccrualUpdates({
        employmentStartDate: startDate,
        currentBalance: pto?.current_balance ?? 0,
        lastAccrualDate: pto?.last_accrual_date ?? null,
        accrualHistory: (pto?.accrual_history ?? []) as AccrualEvent[],
      })

      if (result.hasChanges) {
        const { data: updated } = await supabaseAdmin
          .from('pto_balances')
          .upsert({
            employee_id: emp.id,
            current_balance: result.newBalance,
            last_accrual_date: result.newLastAccrualDate,
            accrual_history: result.newAccrualHistory,
          }, { onConflict: 'employee_id' })
          .select('current_balance')
          .single()

        ptoMap[emp.id] = updated?.current_balance ?? result.newBalance
      } else {
        ptoMap[emp.id] = pto?.current_balance ?? 0
      }
    } else {
      ptoMap[emp.id] = pto?.current_balance ?? 0
    }
  }

  // Build set of holiday_offset dates per employee to exclude their entries from the main sum
  const holidayOffsetDatesByEmp: Record<string, Set<string>> = {}
  for (const o of allTagOverrides ?? []) {
    if (o.tag !== 'holiday_offset') continue
    if (!holidayOffsetDatesByEmp[o.employee_id]) holidayOffsetDatesByEmp[o.employee_id] = new Set()
    holidayOffsetDatesByEmp[o.employee_id].add(o.date)
  }

  const hoursMap: Record<string, number> = {}
  for (const e of entries ?? []) {
    // Skip holiday_offset days — they're counted as flat 8h separately
    if (holidayOffsetDatesByEmp[e.employee_id]?.has(e.date)) continue
    // cap at 8h/day — OT is tracked separately via ot_requests
    hoursMap[e.employee_id] = (hoursMap[e.employee_id] ?? 0) + Math.min(e.total_hours ?? 0, 8)
  }

  // Add 8h for each company holiday with no entry that falls on a salaried employee's scheduled work day
  const todayLA = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date())
  const periodYears = new Set([parseInt(periodStart.slice(0, 4)), parseInt(periodEnd.slice(0, 4))])
  const hMap: Record<string, string> = {}
  for (const y of periodYears) Object.assign(hMap, companyHolidayMap(y))
  const entryDatesByEmp: Record<string, Set<string>> = {}
  for (const e of entries ?? []) {
    if (!entryDatesByEmp[e.employee_id]) entryDatesByEmp[e.employee_id] = new Set()
    entryDatesByEmp[e.employee_id].add(e.date)
  }
  const DAY_ABBR: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }
  function parseScheduleDays(schedule: string | null): Set<number> {
    if (!schedule) return new Set([1, 2, 3, 4, 5])
    const clean = schedule.toLowerCase().replace(/[^a-z]/g, ' ').trim()
    const parts = clean.split(/\s+/)
    const start = DAY_ABBR[parts[0]?.slice(0, 3)]
    const end = DAY_ABBR[parts[parts.length - 1]?.slice(0, 3)]
    if (start === undefined || end === undefined) return new Set([1, 2, 3, 4, 5])
    const days = new Set<number>()
    if (start <= end) { for (let d = start; d <= end; d++) days.add(d) }
    else { for (let d = start; d <= 6; d++) days.add(d); for (let d = 0; d <= end; d++) days.add(d) }
    return days
  }
  // Holiday offset days: always 8h regardless of entry (entry already excluded from hoursMap above)
  for (const o of allTagOverrides ?? []) {
    if (o.tag !== 'holiday_offset') continue
    if (o.date > todayLA) continue
    hoursMap[o.employee_id] = (hoursMap[o.employee_id] ?? 0) + 8
  }

  const holidayHoursMap: Record<string, number> = {}
  for (const [date, ] of Object.entries(hMap)) {
    if (date > todayLA || date < periodStart || date > periodEnd) continue
    const [dy, dm, dd] = date.split('-').map(Number)
    const dow = new Date(dy, dm - 1, dd).getDay()
    for (const emp of employees ?? []) {
      if (emp.employment_type === 'hourly') continue
      if (entryDatesByEmp[emp.id]?.has(date)) continue
      const scheduleDays = parseScheduleDays(emp.shift_schedule)
      if (scheduleDays.has(dow)) {
        hoursMap[emp.id] = (hoursMap[emp.id] ?? 0) + 8
        holidayHoursMap[emp.id] = (holidayHoursMap[emp.id] ?? 0) + 8
      }
    }
  }

  const leaveMap: Record<string, number> = {}
  const ptoPaidByEmp: Record<string, number> = {}
  const ptoUnpaidByEmp: Record<string, number> = {}
  for (const r of leaveRequests ?? []) {
    const days = r.days_requested ?? 0
    leaveMap[r.employee_id] = (leaveMap[r.employee_id] ?? 0) + days
    if (r.leave_type === 'unpaid') {
      ptoUnpaidByEmp[r.employee_id] = (ptoUnpaidByEmp[r.employee_id] ?? 0) + days
    } else {
      ptoPaidByEmp[r.employee_id] = (ptoPaidByEmp[r.employee_id] ?? 0) + days
    }
  }

  const approvedOtByEmp: Record<string, number> = {}
  for (const r of approvedOtRows ?? []) {
    approvedOtByEmp[r.employee_id] = (approvedOtByEmp[r.employee_id] ?? 0) + (r.ot_hours ?? 0)
  }

  // In-progress: employees currently clocked in today (clock_in exists, clock_out null)
  const { data: inProgressEntries } = await supabaseAdmin
    .from('time_entries')
    .select('employee_id, clock_in')
    .eq('date', todayLA)
    .not('clock_in', 'is', null)
    .is('clock_out', null)
  const nowMs = Date.now()
  const inProgressMap: Record<string, number> = {}
  for (const e of inProgressEntries ?? []) {
    const elapsedH = (nowMs - new Date(e.clock_in).getTime()) / 3600000
    inProgressMap[e.employee_id] = Math.round(elapsedH * 100) / 100
  }

  function businessDaysBetween(start: string, end: string): number {
    const s = new Date(start + 'T12:00:00Z')
    const e = new Date(end + 'T12:00:00Z')
    let count = 0
    const cur = new Date(s)
    while (cur <= e) {
      const dow = cur.getUTCDay()
      if (dow !== 0 && dow !== 6) count++
      cur.setUTCDate(cur.getUTCDate() + 1)
    }
    return count
  }

  const workingDaysMap: Record<string, number> = {}
  for (const emp of employees ?? []) {
    const empStartStr = (emp as { employment_start_date?: string | null }).employment_start_date
    const empEndStr = emp.employment_end_date
    const effectiveStart = empStartStr && empStartStr > periodStart ? empStartStr : periodStart
    const effectiveEnd = empEndStr && empEndStr < periodEnd ? empEndStr : periodEnd
    workingDaysMap[emp.id] = effectiveStart <= effectiveEnd
      ? businessDaysBetween(effectiveStart, effectiveEnd)
      : 0
  }

  // Apply day_tag_overrides: adjust working days / paid / unpaid PTO per employee
  for (const o of allTagOverrides ?? []) {
    const dow = new Date(o.date + 'T12:00:00Z').getUTCDay()
    const isBizDay = dow !== 0 && dow !== 6
    if (o.tag === 'off' && isBizDay) {
      workingDaysMap[o.employee_id] = Math.max(0, (workingDaysMap[o.employee_id] ?? 0) - 1)
    } else if (o.tag === 'paid_leave') {
      ptoPaidByEmp[o.employee_id] = (ptoPaidByEmp[o.employee_id] ?? 0) + 1
      leaveMap[o.employee_id] = (leaveMap[o.employee_id] ?? 0) + 1
    } else if (o.tag === 'unpaid_leave') {
      ptoUnpaidByEmp[o.employee_id] = (ptoUnpaidByEmp[o.employee_id] ?? 0) + 1
      leaveMap[o.employee_id] = (leaveMap[o.employee_id] ?? 0) + 1
    }
  }

  type DeductionRow = {
    pto_days_used: number
    shortfall_days: number
    shortfall_deduction: number
    net_pay: number
    intake_booking_incentive: number
    google_review_incentive: number
    performance_incentive: number
    referral_incentive: number
    reimbursements: number
  } | null
  const deductionMap: Record<string, DeductionRow> = {}
  for (const d of deductions ?? []) {
    deductionMap[d.employee_id] = {
      pto_days_used: d.pto_days_used ?? 0,
      shortfall_days: d.shortfall_days ?? 0,
      shortfall_deduction: d.shortfall_deduction ?? 0,
      net_pay: d.net_pay ?? 0,
      intake_booking_incentive: d.intake_booking_incentive ?? 0,
      google_review_incentive: d.google_review_incentive ?? 0,
      performance_incentive: d.performance_incentive ?? 0,
      referral_incentive: d.referral_incentive ?? 0,
      reimbursements: d.reimbursements ?? 0,
    }
  }

  // Strip employment_start_date from employees before passing to client component
  const employeesForView = (employees ?? []).map(emp => ({
    id: emp.id,
    name: emp.name,
    work_email: emp.work_email,
    office_location: emp.office_location,
    monthly_salary: emp.monthly_salary,
    hourly_rate: emp.hourly_rate ?? null,
    employment_type: emp.employment_type ?? null,
    employment_end_date: emp.employment_end_date ?? null,
    shift_schedule: (emp as { shift_schedule?: string | null }).shift_schedule ?? null,
  }))

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Payroll</h1>
        <p className="page-subtitle">Deduction breakdown for the current pay period. Hours are compared against what is expected so far, not the full period.</p>
      </div>
      <PayrollView
        employees={employeesForView}
        hoursMap={hoursMap}
        leaveMap={leaveMap}
        ptoMap={ptoMap}
        deductionMap={deductionMap}
        periodLabel={periodLabel}
        periodStart={periodStart}
        periodEnd={periodEnd}
        approvedOtMap={approvedOtByEmp}
        ptoPaidMap={ptoPaidByEmp}
        ptoUnpaidMap={ptoUnpaidByEmp}
        workingDaysMap={workingDaysMap}
        inProgressMap={inProgressMap}
        holidayHoursMap={holidayHoursMap}
      />
    </div>
  )
}
