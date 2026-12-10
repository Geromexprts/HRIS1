'use client'

import { useState, useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { leaveTypeLabel } from '@/lib/countries'
import { companyHolidayMap } from '@/lib/holidays'

const LA_TZ = 'America/Los_Angeles'
const STANDARD_MONTHLY_HOURS = 173.33

type Emp = {
  id: string; name: string; work_email: string; employee_code: string | null
  role: string; status: string; employment_type: string | null
  employment_start_date: string | null; employment_end_date: string | null
  office_location: string | null
  monthly_salary: number | null; hourly_rate: number | null
  shift_schedule: string | null
  payslip_delivery: string | null
  date_of_birth: string | null
  home_address: string | null
  personal_email: string | null
  mobile_number: string | null
  emergency_contact_name: string | null
  emergency_contact_phone: string | null
  early_clock_in: boolean
  no_break_deduction: boolean
}
type TimeEntry = {
  id: string; date: string; clock_in: string | null; clock_out: string | null
  total_hours: number | null; is_edited: boolean
}
type LeaveRequest = {
  id: string; leave_type: string | null; start_date: string; end_date: string
  days_requested: number; status: string; created_at: string
  reason: string | null; is_half_day: boolean; approver_note: string | null
  reviewed_by: string | null
}
type AuditEntry = {
  id: string; action: string; details: Record<string, unknown>; performed_at: string
}
type DeductionRow = {
  pto_days_used: number; shortfall_days: number; shortfall_deduction: number; net_pay: number
} | null
type PayslipRow = {
  id: string; pay_period_start: string; pay_period_end: string
  monthly_salary: number | null; daily_rate: number | null
  leave_days: number | null; pto_days_used: number | null
  shortfall_days: number | null; shortfall_deduction: number | null; net_pay: number | null
}

const STATUS_BADGE: Record<string, string> = {
  pending: 'badge-amber', approved: 'badge-green', denied: 'badge-red',
}

function fmtDate(d: string) {
  return new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}
function fmtTime(iso: string) {
  return new Date(iso).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: LA_TZ })
}
function fmtH(h: number | null) {
  if (h == null) return '—'
  const hrs = Math.floor(h); const mins = Math.round((h - hrs) * 60)
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`
}
function tenure(startDate: string): string {
  const ms = Date.now() - new Date(startDate + 'T12:00:00').getTime()
  const months = Math.floor(ms / (1000 * 60 * 60 * 24 * 30.44))
  if (months < 1) return 'Less than a month'
  if (months < 12) return `${months} month${months !== 1 ? 's' : ''}`
  const years = Math.floor(months / 12); const rem = months % 12
  return rem > 0 ? `${years}y ${rem}m` : `${years} year${years !== 1 ? 's' : ''}`
}
function fmtMoney(n: number | null) {
  if (n == null) return '—'
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
function dayLabel(d: string) {
  return new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short' })
}

function genDays(from: string, to: string): string[] {
  const days: string[] = []
  const d = new Date(from + 'T12:00:00')
  const end = new Date(to + 'T12:00:00')
  while (d <= end) {
    days.push(d.toISOString().split('T')[0])
    d.setDate(d.getDate() + 1)
  }
  return days
}

type DayTag = 'worked' | 'off' | 'paid_leave' | 'unpaid_leave' | 'missing' | 'holiday' | 'missing_clock_out' | 'missing_clock_in' | 'undertime' | 'holiday_offset'
type TagOverride = { id: string; date: string; tag: string }

const DAY_ABBR: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }

function parseScheduleDays(schedule: string | null): Set<number> {
  if (!schedule) return new Set([1, 2, 3, 4, 5])
  const clean = schedule.toLowerCase().replace(/[^a-z]/g, ' ').trim()
  const parts = clean.split(/\s+/)
  const start = DAY_ABBR[parts[0]?.slice(0, 3)]
  const end = DAY_ABBR[parts[parts.length - 1]?.slice(0, 3)]
  if (start === undefined || end === undefined) return new Set([1, 2, 3, 4, 5])
  const days = new Set<number>()
  if (start <= end) {
    for (let d = start; d <= end; d++) days.add(d)
  } else {
    for (let d = start; d <= 6; d++) days.add(d)
    for (let d = 0; d <= end; d++) days.add(d)
  }
  return days
}

function computeDayTag(
  date: string,
  entry: TimeEntry | null,
  scheduleDays: Set<number>,
  leaves: { start_date: string; end_date: string; leave_type: string | null; status: string }[],
  overrides: TagOverride[],
  isHolidayForEmployee = false,
): DayTag {
  const override = overrides.find(o => o.date === date)
  if (override) return override.tag as DayTag
  if (entry) {
    if (!entry.clock_in) return 'missing_clock_in'
    if (!entry.clock_out) return 'missing_clock_out'
    if ((entry.total_hours ?? 0) < 8) return 'undertime'
    return 'worked'
  }
  if (isHolidayForEmployee) return 'holiday'
  const [y, m, d] = date.split('-').map(Number)
  const dow = new Date(y, m - 1, d).getDay()
  const leave = leaves.find(lr => lr.status === 'approved' && lr.start_date <= date && lr.end_date >= date)
  if (leave) return leave.leave_type === 'unpaid' ? 'unpaid_leave' : 'paid_leave'
  if (!scheduleDays.has(dow)) return 'off'
  return 'missing'
}

const TAG_LABEL: Record<DayTag, string> = {
  worked: 'Worked', off: 'Off', paid_leave: 'Paid Leave', unpaid_leave: 'Unpaid Leave', missing: 'Missing',
  holiday: 'Holiday', missing_clock_out: 'Missing Clock Out', missing_clock_in: 'Missing Clock In',
  undertime: 'Undertime', holiday_offset: 'Holiday Offset',
}
const TAG_COLOR: Record<DayTag, string> = {
  worked: 'var(--green)', off: 'var(--text-muted)', paid_leave: 'var(--amber)', unpaid_leave: '#f97316', missing: 'var(--red)',
  holiday: '#6366f1', missing_clock_out: '#f97316', missing_clock_in: '#f97316',
  undertime: '#eab308', holiday_offset: '#8b5cf6',
}

function utcToLAInput(iso: string): string {
  const d = new Date(iso)
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: LA_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d)
  const get = (t: string) => parts.find(p => p.type === t)!.value
  const h = get('hour') === '24' ? '00' : get('hour')
  return `${get('year')}-${get('month')}-${get('day')}T${h}:${get('minute')}`
}
function laInputToUTC(localStr: string): string {
  const [datePart, timePart] = localStr.split('T')
  const [year, month, day] = datePart.split('-').map(Number)
  const [hours, minutes] = timePart.split(':').map(Number)
  for (const offsetH of [7, 8]) {
    const candidate = new Date(Date.UTC(year, month - 1, day, hours + offsetH, minutes))
    if (utcToLAInput(candidate.toISOString()) === localStr) return candidate.toISOString()
  }
  return new Date(Date.UTC(year, month - 1, day, hours + 7, minutes)).toISOString()
}

const VALID_TABS = ['overview', 'time', 'leave', 'payroll', 'pto', 'audit'] as const
type Tab = typeof VALID_TABS[number]

export function EmployeeProfileView({ emp, managerName, approverName, pto, ptoAccrualHistory = [], leaveRequests: initialLeaveRequests, timeEntries, deductionRow, auditLog, payslipHistory, periodStart, periodEnd, prevPeriodStart, prevPeriodEnd, approvedOtHours = 0, initialOtRequests = [], prevEmpId = null, nextEmpId = null }: {
  emp: Emp
  managerName: string | null
  approverName: string | null
  pto: number
  ptoAccrualHistory?: { date: string; type: string; days: number; note: string }[]
  leaveRequests: LeaveRequest[]
  timeEntries: TimeEntry[]
  deductionRow: DeductionRow
  auditLog: AuditEntry[]
  payslipHistory: PayslipRow[]
  periodStart: string
  periodEnd: string
  prevPeriodStart?: string
  prevPeriodEnd?: string
  approvedOtHours?: number
  initialOtRequests?: { date: string; ot_hours: number; status: string }[]
  prevEmpId?: string | null
  nextEmpId?: string | null
}) {
  const searchParams = useSearchParams()
  const router = useRouter()
  const initialTab = (() => { const t = searchParams.get('tab'); return VALID_TABS.includes(t as Tab) ? t as Tab : 'overview' })()
  const [tab, setTab] = useState<Tab>(initialTab)

  function changeTab(t: Tab) {
    setTab(t)
    router.replace(`/dashboard/admin/employees/${emp.id}?tab=${t}`, { scroll: false })
  }
  const [showPtoHistory, setShowPtoHistory] = useState(false)
  const [leaveStatus, setLeaveStatus] = useState<'all' | 'pending' | 'approved' | 'denied'>('all')
  const [earlyClockIn, setEarlyClockIn] = useState(emp.early_clock_in)
  const [toggling, setToggling] = useState(false)
  const [noBreakDeduction, setNoBreakDeduction] = useState(emp.no_break_deduction)
  const [togglingBreak, setTogglingBreak] = useState(false)
  const [empType, setEmpType] = useState(emp.employment_type ?? 'full-time')
  const [empEndDate, setEmpEndDate] = useState(emp.employment_end_date ?? '')
  const [empSalary, setEmpSalary] = useState<number | null>(emp.monthly_salary)
  const [empHourlyRate, setEmpHourlyRate] = useState<number | null>(emp.hourly_rate)
  const [empEditField, setEmpEditField] = useState<string | null>(null)
  const [empEditVal, setEmpEditVal] = useState('')
  const [empSaving, setEmpSaving] = useState(false)
  const [empError, setEmpError] = useState('')
  const [otUnlocks, setOtUnlocks] = useState<{ id: string; date: string }[]>([])
  const [otUnlockDate, setOtUnlockDate] = useState('')
  const [otUnlockSaving, setOtUnlockSaving] = useState(false)
  const [otUnlockError, setOtUnlockError] = useState('')
  const [savingUnlockDate, setSavingUnlockDate] = useState<string | null>(null)
  const [fileOtDate, setFileOtDate] = useState('')
  const [fileOtHours, setFileOtHours] = useState('')
  const [fileOtReason, setFileOtReason] = useState('')
  const [fileOtSaving, setFileOtSaving] = useState(false)
  const [fileOtError, setFileOtError] = useState('')
  const [fileOtSuccess, setFileOtSuccess] = useState('')
  const [entries, setEntries] = useState<TimeEntry[]>(timeEntries)
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>(initialLeaveRequests)
  const [viewPeriodStart, setViewPeriodStart] = useState(periodStart)
  const [viewPeriodEnd, setViewPeriodEnd] = useState(periodEnd)
  const [periodLoading, setPeriodLoading] = useState(false)
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')
  const [viewApprovedOtHours, setViewApprovedOtHours] = useState(approvedOtHours)
  const [otRequests, setOtRequests] = useState<{ date: string; ot_hours: number; status: string }[]>(initialOtRequests)
  const [editingEntry, setEditingEntry] = useState<TimeEntry | null>(null)
  const [editClockIn, setEditClockIn] = useState('')
  const [editClockOut, setEditClockOut] = useState('')
  const [editReason, setEditReason] = useState('')
  const [editSkipBreak, setEditSkipBreak] = useState(false)
  const [editSaving, setEditSaving] = useState(false)
  const [editError, setEditError] = useState('')
  const [showAddModal, setShowAddModal] = useState(false)
  const [addDate, setAddDate] = useState('')
  const [addClockIn, setAddClockIn] = useState('')
  const [addClockOut, setAddClockOut] = useState('')
  const [addNote, setAddNote] = useState('')
  const [addSkipBreak, setAddSkipBreak] = useState(false)
  const [addSaving, setAddSaving] = useState(false)
  const [addError, setAddError] = useState('')
  const [tagOverrides, setTagOverrides] = useState<TagOverride[]>([])
  const [savingTag, setSavingTag] = useState<string | null>(null)
  const [deletingEntryId, setDeletingEntryId] = useState<string | null>(null)
  const [deleteEntryError, setDeleteEntryError] = useState('')
  const [savingLeaveType, setSavingLeaveType] = useState<string | null>(null)
  const [tagFilter, setTagFilter] = useState<string>('')

  async function saveEmpField(field: string, value: unknown) {
    setEmpSaving(true)
    setEmpError('')
    try {
      const res = await fetch(`/api/admin/employees/${emp.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: value === '' ? null : value }),
      })
      if (!res.ok) {
        const d = await res.json()
        setEmpError(d.error ?? 'Save failed')
      } else {
        const d = await res.json()
        if (field === 'employment_type') setEmpType(d.employment_type ?? 'full-time')
        if (field === 'employment_end_date') setEmpEndDate(d.employment_end_date ?? '')
        if (field === 'monthly_salary') setEmpSalary(d.monthly_salary)
        if (field === 'hourly_rate') setEmpHourlyRate(d.hourly_rate)
        setEmpEditField(null)
      }
    } catch {
      setEmpError('Network error')
    }
    setEmpSaving(false)
  }

  useEffect(() => {
    fetch(`/api/admin/ot-unlock?employee_id=${emp.id}`)
      .then(r => r.ok ? r.json() : [])
      .then(d => Array.isArray(d) ? setOtUnlocks(d) : null)
      .catch(() => null)
  }, [emp.id])

  useEffect(() => {
    fetch(`/api/admin/day-tag-overrides?employee_id=${emp.id}&from=${viewPeriodStart}&to=${viewPeriodEnd}`)
      .then(r => r.json())
      .then(data => setTagOverrides(Array.isArray(data) ? data : []))
      .catch(() => null)
  }, [emp.id, viewPeriodStart, viewPeriodEnd])

  async function addOtUnlock() {
    if (!otUnlockDate) return
    setOtUnlockSaving(true)
    setOtUnlockError('')
    try {
      const res = await fetch('/api/admin/ot-unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ employee_id: emp.id, date: otUnlockDate }),
      })
      const d = await res.json()
      if (!res.ok) { setOtUnlockError(d.error ?? 'Failed'); }
      else { setOtUnlocks(prev => [...prev.filter(u => u.date !== d.date), d]); setOtUnlockDate('') }
    } catch { setOtUnlockError('Network error') }
    setOtUnlockSaving(false)
  }

  async function revokeOtUnlock(date: string) {
    await fetch('/api/admin/ot-unlock', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_id: emp.id, date }),
    })
    setOtUnlocks(prev => prev.filter(u => u.date !== date))
  }

  async function unlockOtDate(date: string) {
    setSavingUnlockDate(date)
    try {
      const res = await fetch('/api/admin/ot-unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ employee_id: emp.id, date }),
      })
      const d = await res.json()
      if (res.ok) setOtUnlocks(prev => [...prev.filter(u => u.date !== d.date), d])
    } catch { }
    setSavingUnlockDate(null)
  }

  async function fileOtOnBehalf() {
    if (!fileOtDate || !fileOtHours) return
    setFileOtSaving(true)
    setFileOtError('')
    setFileOtSuccess('')
    try {
      const res = await fetch('/api/admin/ot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ employee_id: emp.id, date: fileOtDate, ot_hours: parseFloat(fileOtHours), reason: fileOtReason || null }),
      })
      const d = await res.json()
      if (!res.ok) { setFileOtError(d.error ?? 'Failed') }
      else {
        setFileOtSuccess(`${fileOtHours}h OT filed for ${fileOtDate} and auto-approved.`)
        setFileOtDate('')
        setFileOtHours('')
        setFileOtReason('')
      }
    } catch { setFileOtError('Network error') }
    setFileOtSaving(false)
  }

  async function saveTagOverride(date: string, tag: string | null) {
    setSavingTag(date)
    try {
      const res = await fetch('/api/admin/day-tag-overrides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ employee_id: emp.id, date, tag }),
      })
      if (res.ok) {
        if (tag === null) {
          setTagOverrides(prev => prev.filter(o => o.date !== date))
        } else {
          setTagOverrides(prev => {
            const existing = prev.find(o => o.date === date)
            if (existing) return prev.map(o => o.date === date ? { ...o, tag } : o)
            return [...prev, { id: '', date, tag }]
          })
        }
      }
    } catch { /* ignore */ }
    setSavingTag(null)
  }

  async function saveLeaveType(leaveId: string, leave_type: string) {
    setSavingLeaveType(leaveId)
    try {
      const res = await fetch(`/api/admin/leave/${leaveId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leave_type }),
      })
      if (res.ok) {
        setLeaveRequests(prev => prev.map(r => r.id === leaveId ? { ...r, leave_type } : r))
      }
    } catch { /* ignore */ }
    setSavingLeaveType(null)
  }

  async function deleteEntry(entryId: string) {
    setDeletingEntryId(entryId)
    setDeleteEntryError('')
    try {
      const res = await fetch('/api/admin/time', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId }),
      })
      if (!res.ok) {
        const d = await res.json()
        setDeleteEntryError(d.error ?? 'Delete failed')
      } else {
        setEntries(prev => prev.filter(e => e.id !== entryId))
        setEditingEntry(null)
      }
    } catch { setDeleteEntryError('Network error') }
    setDeletingEntryId(null)
  }

  async function fetchPeriod(from: string, to: string) {
    if (!from || !to) return
    setPeriodLoading(true)
    try {
      const res = await fetch(`/api/admin/time?employee_id=${emp.id}&from=${from}&to=${to}`)
      if (res.ok) {
        const d = await res.json()
        setEntries(d.entries ?? [])
        setLeaveRequests(d.leaveRequests ?? [])
        setViewApprovedOtHours(d.approvedOtHours ?? 0)
        setOtRequests(d.otRequests ?? [])
        setViewPeriodStart(from)
        setViewPeriodEnd(to)
      }
    } catch { /* keep existing data */ }
    setPeriodLoading(false)
  }

  function openAddModal() {
    setAddDate('')
    setAddClockIn('')
    setAddClockOut('')
    setAddNote('')
    setAddSkipBreak(noBreakDeduction)
    setAddError('')
    setShowAddModal(true)
  }

  async function saveAdd() {
    if (!addDate || !addClockIn) { setAddError('Date and clock-in are required.'); return }
    setAddSaving(true)
    setAddError('')
    try {
      const res = await fetch('/api/admin/time', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employee_id: emp.id,
          date: addDate,
          clock_in: laInputToUTC(`${addDate}T${addClockIn}`),
          clock_out: addClockOut ? laInputToUTC(`${addDate}T${addClockOut}`) : null,
          edit_note: addNote || null,
          skip_break: addSkipBreak,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setAddError(data.error ?? 'Failed to add entry.')
      } else {
        setEntries(prev => [data, ...prev].sort((a, b) => b.date.localeCompare(a.date)))
        setShowAddModal(false)
      }
    } catch {
      setAddError('Network error')
    }
    setAddSaving(false)
  }

  function openEdit(e: TimeEntry) {
    setEditingEntry(e)
    setEditClockIn(e.clock_in ? utcToLAInput(e.clock_in) : '')
    setEditClockOut(e.clock_out ? utcToLAInput(e.clock_out) : '')
    setEditReason('')
    setEditSkipBreak(noBreakDeduction)
    setEditError('')
  }

  async function saveEdit() {
    if (!editingEntry) return
    setEditSaving(true)
    setEditError('')
    try {
      const res = await fetch('/api/admin/time', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entryId: editingEntry.id,
          clock_in: editClockIn ? laInputToUTC(editClockIn) : null,
          clock_out: editClockOut ? laInputToUTC(editClockOut) : null,
          edit_note: editReason || 'Admin correction',
          skip_break: editSkipBreak,
        }),
      })
      if (!res.ok) {
        const data = await res.json()
        setEditError(data.error ?? 'Save failed')
      } else {
        const updated = await res.json()
        setEntries(prev => prev.map(e => e.id === updated.id
          ? { ...e, clock_in: updated.clock_in, clock_out: updated.clock_out, total_hours: updated.total_hours, is_edited: true }
          : e
        ))
        setEditingEntry(null)
      }
    } catch {
      setEditError('Network error')
    }
    setEditSaving(false)
  }

  const isHourly = emp.employment_type === 'hourly'
  const totalHours = (() => {
    if (isHourly) return entries.reduce((s, e) => s + (e.total_hours ?? 0), 0)
    const approvedOtByDate: Record<string, number> = {}
    for (const r of otRequests) {
      if (r.status === 'approved') approvedOtByDate[r.date] = (approvedOtByDate[r.date] ?? 0) + r.ot_hours
    }
    const holidayOffsetDates = new Set(tagOverrides.filter(o => o.tag === 'holiday_offset').map(o => o.date))
    let sum = entries.reduce((s, e) => {
      // Holiday offset days are always counted as flat 8h separately — skip entry hours for them
      if (holidayOffsetDates.has(e.date)) return s
      const capped = Math.min(e.total_hours ?? 0, 8)
      return s + capped + (approvedOtByDate[e.date] ?? 0)
    }, 0)
    // Holiday days with no entry count as 8h for salaried employees (only past/today holidays)
    const todayLA = new Intl.DateTimeFormat('en-CA', { timeZone: LA_TZ }).format(new Date())
    const scheduleDays = parseScheduleDays(emp.shift_schedule)
    const entryDates = new Set(entries.map(e => e.date))
    const allDays = genDays(viewPeriodStart, viewPeriodEnd)
    const hMapYears = new Set(allDays.map(d => parseInt(d.split('-')[0])))
    const hMap: Record<string, string> = {}
    for (const y of hMapYears) Object.assign(hMap, companyHolidayMap(y))
    for (const date of allDays) {
      if (date > todayLA) continue
      if (!entryDates.has(date) && hMap[date]) {
        const [dy, dm, dd] = date.split('-').map(Number)
        if (scheduleDays.has(new Date(dy, dm - 1, dd).getDay())) sum += 8
      }
      // Holiday offset: always 8h regardless of entry (entry hours excluded from reduce above)
      if (tagOverrides.some(o => o.date === date && o.tag === 'holiday_offset')) {
        sum += 8
      }
      // Approved paid leave days count as 8h for salaried employees
      if (!entryDates.has(date) && !hMap[date]) {
        const [dy, dm, dd] = date.split('-').map(Number)
        const isSchedDay = scheduleDays.has(new Date(dy, dm - 1, dd).getDay())
        const isPaidLeave = leaveRequests.some(lr =>
          lr.status === 'approved' && lr.leave_type !== 'unpaid' &&
          lr.start_date <= date && lr.end_date >= date
        )
        if (isSchedDay && isPaidLeave) sum += 8
      }
    }
    return sum
  })()
  const otHours = viewApprovedOtHours
  const regularHours = totalHours - otHours
  const daysPresent = (() => {
    const worked = entries.filter(e => e.clock_in).length
    if (isHourly) return worked
    // Count company holidays with no entry as present days (they're paid)
    const entryDates = new Set(entries.map(e => e.date))
    const scheduleDays = parseScheduleDays(emp.shift_schedule)
    const allDays = genDays(viewPeriodStart, viewPeriodEnd)
    const hMapYears = new Set(allDays.map(d => parseInt(d.split('-')[0])))
    const hMap: Record<string, string> = {}
    for (const y of hMapYears) Object.assign(hMap, companyHolidayMap(y))
    const todayLA2 = new Intl.DateTimeFormat('en-CA', { timeZone: LA_TZ }).format(new Date())
    const holidayDays = allDays.filter(date => {
      if (date > todayLA2 || entryDates.has(date) || !hMap[date]) return false
      const [dy, dm, dd] = date.split('-').map(Number)
      return scheduleDays.has(new Date(dy, dm - 1, dd).getDay())
    }).length
    const offsetDays = allDays.filter(date =>
      date <= todayLA2 && !entryDates.has(date) && tagOverrides.some(o => o.date === date && o.tag === 'holiday_offset')
    ).length
    const paidLeaveDays = allDays.filter(date => {
      if (date > todayLA2 || entryDates.has(date) || hMap[date]) return false
      const [dy, dm, dd] = date.split('-').map(Number)
      if (!scheduleDays.has(new Date(dy, dm - 1, dd).getDay())) return false
      return leaveRequests.some(lr =>
        lr.status === 'approved' && lr.leave_type !== 'unpaid' &&
        lr.start_date <= date && lr.end_date >= date
      )
    }).length
    return worked + holidayDays + offsetDays + paidLeaveDays
  })()
  const dailyRate = emp.monthly_salary ? (emp.monthly_salary / STANDARD_MONTHLY_HOURS) * 8 : null
  const effectiveHourlyRate = emp.hourly_rate ?? (emp.monthly_salary ? emp.monthly_salary / STANDARD_MONTHLY_HOURS : null)
  const hourlyRate = effectiveHourlyRate
  const netPay = isHourly && emp.hourly_rate
    ? Math.round(totalHours * emp.hourly_rate * 100) / 100
    : deductionRow?.net_pay ?? emp.monthly_salary
  const pendingLeave = leaveRequests.filter(r => r.status === 'pending')
  const approvedLeave = leaveRequests.filter(r => r.status === 'approved')

  const filteredLeave = leaveStatus === 'all' ? leaveRequests : leaveRequests.filter(r => r.status === leaveStatus)

  const TABS: { id: Tab; label: string }[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'time', label: `Time Log (${entries.length})` },
    { id: 'leave', label: `Leave (${leaveRequests.length})` },
    { id: 'payroll', label: 'Payroll' },
    { id: 'pto', label: 'PTO' },
    { id: 'audit', label: `Audit Trail (${auditLog.length})` },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
      {/* Stat bar */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 12, marginBottom: 20 }}>
        <div className="stat-card" style={{ cursor: 'pointer' }} onClick={() => setShowPtoHistory(v => !v)}>
          <div className="stat-label">PTO Balance <span style={{ fontSize: 10, color: 'var(--accent)' }}>{showPtoHistory ? '▲' : '▼ history'}</span></div>
          <div className="stat-value" style={{ fontSize: 22, color: pto * 8 < 24 ? 'var(--amber)' : 'var(--green)' }}>
            {(pto * 8).toFixed(0)}<span className="stat-unit">h</span>
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Period Hours</div>
          <div className="stat-value" style={{ fontSize: 22 }}>{fmtH(Math.round(totalHours * 10) / 10)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">OT This Period</div>
          <div className="stat-value" style={{ fontSize: 22, color: otHours > 0 ? 'var(--amber)' : 'var(--text-muted)' }}>{fmtH(Math.round(otHours * 10) / 10)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Pending Leave</div>
          <div className="stat-value" style={{ fontSize: 22, color: pendingLeave.length > 0 ? 'var(--amber)' : 'var(--text-muted)' }}>{pendingLeave.length}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Net Pay (Period)</div>
          <div className="stat-value" style={{ fontSize: 18, color: 'var(--green)' }}>
            {netPay != null ? `$${netPay.toLocaleString('en-US', { maximumFractionDigits: 0 })}` : '—'}
          </div>
        </div>
      </div>

      {/* PTO History panel */}
      {showPtoHistory && (() => {
        const ptoLeaves = leaveRequests.filter(r => r.status === 'approved' && r.leave_type === 'pto')
        type HItem = { date: string; kind: 'accrual' | 'used'; days: number; type?: string; note?: string; range?: string }
        const items: HItem[] = [
          ...ptoAccrualHistory.map(e => ({ date: e.date, kind: 'accrual' as const, days: e.days, type: e.type, note: e.note })),
          ...ptoLeaves.map(l => ({ date: l.start_date, kind: 'used' as const, days: -l.days_requested, range: l.start_date === l.end_date ? l.start_date : `${l.start_date} → ${l.end_date}` })),
        ].sort((a, b) => b.date.localeCompare(a.date))
        return (
          <div className="card" style={{ marginBottom: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
              <div className="card-title" style={{ margin: 0 }}>PTO History</div>
              <button onClick={() => setShowPtoHistory(false)} style={{ fontSize: 12, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer' }}>Close</button>
            </div>
            {items.length === 0
              ? <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>No PTO history yet.</p>
              : (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--border)' }}>
                      {['Date', 'Type', 'Days', 'Note / Range'].map(h => (
                        <th key={h} style={{ textAlign: 'left', padding: '5px 10px', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((e, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid var(--border)' }}>
                        <td style={{ padding: '7px 10px', fontVariantNumeric: 'tabular-nums', color: 'var(--text-muted)' }}>{e.date}</td>
                        <td style={{ padding: '7px 10px' }}>
                          {e.kind === 'used'
                            ? <span style={{ fontSize: 11, fontWeight: 600, borderRadius: 4, padding: '2px 7px', background: 'rgba(239,68,68,0.12)', color: 'var(--red)' }}>PTO used</span>
                            : <span style={{ fontSize: 11, fontWeight: 600, borderRadius: 4, padding: '2px 7px', background: e.type === 'manual_adjustment' ? 'rgba(99,102,241,0.12)' : e.type === 'annual_reset' ? 'rgba(34,197,94,0.12)' : 'rgba(251,191,36,0.15)', color: e.type === 'manual_adjustment' ? 'var(--accent)' : e.type === 'annual_reset' ? 'var(--green)' : 'var(--amber)' }}>{e.type!.replace(/_/g, ' ')}</span>
                          }
                        </td>
                        <td style={{ padding: '7px 10px', fontVariantNumeric: 'tabular-nums', fontWeight: 600, color: e.days >= 0 ? 'var(--green)' : 'var(--red)' }}>{e.days > 0 ? '+' : ''}{e.days}</td>
                        <td style={{ padding: '7px 10px', color: 'var(--text-secondary)' }}>{e.range ?? e.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
          </div>
        )
      })()}

      {/* Tabs + Prev/Next nav */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <div className="tabs" style={{ marginBottom: 0 }}>
          {TABS.map(t => (
            <button key={t.id} onClick={() => changeTab(t.id)} className={`tab-btn ${tab === t.id ? 'active' : ''}`}>
              {t.label}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 6, flexShrink: 0, marginLeft: 12 }}>
          {prevEmpId && (
            <Link href={`/dashboard/admin/employees/${prevEmpId}?tab=${tab}`} style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-muted)', textDecoration: 'none', padding: '4px 10px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', whiteSpace: 'nowrap' }}>
              ← Prev
            </Link>
          )}
          {nextEmpId && (
            <Link href={`/dashboard/admin/employees/${nextEmpId}?tab=${tab}`} style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-muted)', textDecoration: 'none', padding: '4px 10px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface)', whiteSpace: 'nowrap' }}>
              Next →
            </Link>
          )}
        </div>
      </div>

      {/* ── Overview ── */}
      {tab === 'overview' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
            <div className="card">
              <div className="card-title" style={{ marginBottom: 14 }}>Profile</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
                {[
                  { label: 'Full Name', value: emp.name },
                  { label: 'Work Email', value: emp.work_email },
                  { label: 'Employee Code', value: emp.employee_code ?? '—' },
                  { label: 'Office Location', value: emp.office_location ?? '—' },
                  { label: 'Role', value: emp.role },
                ].map(row => (
                  <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ color: 'var(--text-muted)' }}>{row.label}</span>
                    <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{row.value}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="card">
              <div className="card-title" style={{ marginBottom: 14 }}>Employment</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
                {/* Editable: Type */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Type</span>
                  {empEditField === 'employment_type' ? (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <select value={empEditVal} onChange={e => setEmpEditVal(e.target.value)} style={{ fontSize: 12, padding: '2px 6px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)' }}>
                        {['full-time', 'part-time', 'hourly', 'contractor'].map(o => <option key={o} value={o}>{o}</option>)}
                      </select>
                      <button disabled={empSaving} onClick={() => saveEmpField('employment_type', empEditVal)} style={{ fontSize: 11, padding: '3px 8px', borderRadius: 5, border: 'none', background: 'var(--accent)', color: '#fff', cursor: 'pointer', fontWeight: 600 }}>Save</button>
                      <button onClick={() => setEmpEditField(null)} style={{ fontSize: 11, padding: '3px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-muted)', cursor: 'pointer' }}>✕</button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <span style={{ fontWeight: 500, color: 'var(--text-primary)', textTransform: 'capitalize' }}>{empType}</span>
                      <button onClick={() => { setEmpEditField('employment_type'); setEmpEditVal(empType); setEmpError('') }} style={{ fontSize: 10, padding: '2px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer' }}>Edit</button>
                    </div>
                  )}
                </div>
                {/* Editable: Monthly Salary */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Monthly Salary</span>
                  {empEditField === 'monthly_salary' ? (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input type="number" value={empEditVal} onChange={e => setEmpEditVal(e.target.value)} min={0} step={0.01} style={{ width: 100, fontSize: 12, padding: '2px 6px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)' }} />
                      <button disabled={empSaving} onClick={() => saveEmpField('monthly_salary', empEditVal ? parseFloat(empEditVal) : null)} style={{ fontSize: 11, padding: '3px 8px', borderRadius: 5, border: 'none', background: 'var(--accent)', color: '#fff', cursor: 'pointer', fontWeight: 600 }}>Save</button>
                      <button onClick={() => setEmpEditField(null)} style={{ fontSize: 11, padding: '3px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-muted)', cursor: 'pointer' }}>✕</button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <span style={{ fontWeight: 500, color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>{fmtMoney(empSalary)}</span>
                      <button onClick={() => { setEmpEditField('monthly_salary'); setEmpEditVal(empSalary != null ? String(empSalary) : ''); setEmpError('') }} style={{ fontSize: 10, padding: '2px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer' }}>Edit</button>
                    </div>
                  )}
                </div>
                {/* Editable: Hourly Rate */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Hourly Rate</span>
                  {empEditField === 'hourly_rate' ? (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input type="number" value={empEditVal} onChange={e => setEmpEditVal(e.target.value)} min={0} step={0.01} style={{ width: 100, fontSize: 12, padding: '2px 6px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)' }} />
                      <button disabled={empSaving} onClick={() => saveEmpField('hourly_rate', empEditVal ? parseFloat(empEditVal) : null)} style={{ fontSize: 11, padding: '3px 8px', borderRadius: 5, border: 'none', background: 'var(--accent)', color: '#fff', cursor: 'pointer', fontWeight: 600 }}>Save</button>
                      <button onClick={() => setEmpEditField(null)} style={{ fontSize: 11, padding: '3px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-muted)', cursor: 'pointer' }}>✕</button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <span style={{ fontWeight: 500, color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>{empHourlyRate != null ? `$${empHourlyRate.toFixed(2)}/hr` : '—'}</span>
                      <button onClick={() => { setEmpEditField('hourly_rate'); setEmpEditVal(empHourlyRate != null ? String(empHourlyRate) : ''); setEmpError('') }} style={{ fontSize: 10, padding: '2px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer' }}>Edit</button>
                    </div>
                  )}
                </div>
                {/* Read-only rows */}
                {[
                  { label: 'Status', value: emp.status },
                  { label: 'Start Date', value: emp.employment_start_date ? fmtDate(emp.employment_start_date) : '—' },
                  { label: 'Tenure', value: emp.employment_start_date ? tenure(emp.employment_start_date) : '—' },
                  { label: 'Manager', value: managerName ?? '—' },
                  { label: 'Approver', value: approverName ?? '—' },
                  { label: 'Shift', value: emp.shift_schedule ?? '—' },
                ].map(row => (
                  <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ color: 'var(--text-muted)' }}>{row.label}</span>
                    <span style={{ fontWeight: 500, color: 'var(--text-primary)', textTransform: 'capitalize' }}>{row.value}</span>
                  </div>
                ))}
                {/* Editable: End Date */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ color: 'var(--text-muted)' }}>End Date</span>
                  {empEditField === 'employment_end_date' ? (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input type="date" value={empEditVal} onChange={e => setEmpEditVal(e.target.value)} style={{ fontSize: 12, padding: '2px 6px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)' }} />
                      <button disabled={empSaving} onClick={() => saveEmpField('employment_end_date', empEditVal || null)} style={{ fontSize: 11, padding: '3px 8px', borderRadius: 5, border: 'none', background: 'var(--accent)', color: '#fff', cursor: 'pointer', fontWeight: 600 }}>Save</button>
                      <button onClick={() => setEmpEditField(null)} style={{ fontSize: 11, padding: '3px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-muted)', cursor: 'pointer' }}>✕</button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{empEndDate ? fmtDate(empEndDate) : '—'}</span>
                      <button onClick={() => { setEmpEditField('employment_end_date'); setEmpEditVal(empEndDate); setEmpError('') }} style={{ fontSize: 10, padding: '2px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer' }}>Edit</button>
                    </div>
                  )}
                </div>
                {empError && <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 4 }}>{empError}</div>}
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <span style={{ color: 'var(--text-muted)' }}>Early Clock-In</span>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>Allow before 8:00 AM PST</div>
                  </div>
                  <button
                    disabled={toggling}
                    onClick={async () => {
                      setToggling(true)
                      const res = await fetch(`/api/admin/employees/${emp.id}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ early_clock_in: !earlyClockIn }),
                      })
                      if (res.ok) setEarlyClockIn(v => !v)
                      setToggling(false)
                    }}
                    style={{
                      width: 44, height: 24, borderRadius: 12, border: 'none', cursor: toggling ? 'wait' : 'pointer',
                      background: earlyClockIn ? 'var(--accent)' : 'var(--border)',
                      position: 'relative', transition: 'background 0.2s', flexShrink: 0,
                    }}
                    title={earlyClockIn ? 'Click to disable early clock-in' : 'Click to allow early clock-in'}
                  >
                    <span style={{
                      position: 'absolute', top: 3, left: earlyClockIn ? 23 : 3,
                      width: 18, height: 18, borderRadius: '50%', background: '#fff',
                      transition: 'left 0.2s', boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                    }} />
                  </button>
                </div>
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <span style={{ color: 'var(--text-muted)' }}>Skip Break Deduction</span>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>No 1-hour auto-deduction on clock-out</div>
                  </div>
                  <button
                    disabled={togglingBreak}
                    onClick={async () => {
                      setTogglingBreak(true)
                      const res = await fetch(`/api/admin/employees/${emp.id}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ no_break_deduction: !noBreakDeduction }),
                      })
                      if (res.ok) setNoBreakDeduction(v => !v)
                      setTogglingBreak(false)
                    }}
                    style={{
                      width: 44, height: 24, borderRadius: 12, border: 'none', cursor: togglingBreak ? 'wait' : 'pointer',
                      background: noBreakDeduction ? 'var(--accent)' : 'var(--border)',
                      position: 'relative', transition: 'background 0.2s', flexShrink: 0,
                    }}
                    title={noBreakDeduction ? 'Click to re-enable break deduction' : 'Click to skip break deduction'}
                  >
                    <span style={{
                      position: 'absolute', top: 3, left: noBreakDeduction ? 23 : 3,
                      width: 18, height: 18, borderRadius: '50%', background: '#fff',
                      transition: 'left 0.2s', boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                    }} />
                  </button>
                </div>
              </div>
            </div>
          </div>
          {(emp.date_of_birth || emp.home_address || emp.personal_email || emp.mobile_number || emp.emergency_contact_name || emp.emergency_contact_phone) && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
              <div className="card">
                <div className="card-title" style={{ marginBottom: 14 }}>Personal Details</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
                  {[
                    { label: 'Date of Birth', value: emp.date_of_birth ? fmtDate(emp.date_of_birth) : null },
                    { label: 'Personal Email', value: emp.personal_email },
                    { label: 'Mobile Number', value: emp.mobile_number },
                    { label: 'Home Address', value: emp.home_address },
                  ].filter(r => r.value).map(row => (
                    <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                      <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>{row.label}</span>
                      <span style={{ fontWeight: 500, color: 'var(--text-primary)', textAlign: 'right', wordBreak: 'break-word' }}>{row.value}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="card">
                <div className="card-title" style={{ marginBottom: 14 }}>Emergency Contact</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
                  {[
                    { label: 'Name & Relationship', value: emp.emergency_contact_name },
                    { label: 'Mobile Number', value: emp.emergency_contact_phone },
                  ].filter(r => r.value).map(row => (
                    <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ color: 'var(--text-muted)' }}>{row.label}</span>
                      <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{row.value}</span>
                    </div>
                  ))}
                  {!emp.emergency_contact_name && !emp.emergency_contact_phone && (
                    <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>Not provided</span>
                  )}
                </div>
              </div>
            </div>
          )}
          <div className="card">
            <div className="card-title" style={{ marginBottom: 14 }}>Payroll — Current Period</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 16, fontSize: 13 }}>
              {[
                { label: 'Monthly Salary', value: isHourly ? '— (hourly)' : fmtMoney(emp.monthly_salary) },
                { label: 'Daily Rate', value: isHourly ? '— (hourly)' : (dailyRate != null ? `$${dailyRate.toFixed(2)}` : '—') },
                { label: 'Hourly Rate', value: emp.hourly_rate != null ? `$${emp.hourly_rate.toFixed(2)} (set)` : (hourlyRate != null ? `$${hourlyRate.toFixed(2)} (derived)` : '—') },
                { label: 'Total Hours', value: fmtH(Math.round(totalHours * 10) / 10) },
                { label: 'Regular Hours', value: fmtH(Math.round(regularHours * 10) / 10) },
                { label: 'OT Hours', value: fmtH(Math.round(otHours * 10) / 10) },
                { label: 'PTO Used', value: deductionRow?.pto_days_used != null ? `${(deductionRow.pto_days_used * 8).toFixed(0)} hrs` : '—' },
                { label: isHourly ? 'Est. Gross' : 'Net Pay', value: netPay != null ? fmtMoney(netPay) : '—' },
              ].map(row => (
                <div key={row.label}>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 3 }}>{row.label}</div>
                  <div style={{ fontSize: 15, fontWeight: row.label === 'Net Pay' ? 700 : 500, color: row.label === 'Net Pay' ? 'var(--green)' : row.label === 'Pay Deduction' && row.value !== '—' ? 'var(--red)' : 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>{row.value}</div>
                </div>
              ))}
            </div>
          </div>
          {/* OT Date Unlocks */}
          <div className="card">
            <div className="card-title" style={{ marginBottom: 4 }}>Past-Date Edit & OT Unlocks</div>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
              Allow this employee to edit their time entry and file overtime for a specific past date. One unlock grants both. Unlocks are one-time — they expire once used.
            </p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: otUnlocks.length > 0 ? 12 : 0 }}>
              <input
                type="date"
                value={otUnlockDate}
                onChange={e => setOtUnlockDate(e.target.value)}
                style={{ fontSize: 12, padding: '4px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)' }}
              />
              <button
                disabled={!otUnlockDate || otUnlockSaving}
                onClick={addOtUnlock}
                style={{ fontSize: 12, padding: '5px 12px', borderRadius: 5, border: 'none', background: 'var(--accent)', color: '#fff', cursor: 'pointer', fontWeight: 600, opacity: !otUnlockDate ? 0.5 : 1 }}
              >
                {otUnlockSaving ? 'Saving…' : 'Unlock Date'}
              </button>
              {otUnlockError && <span style={{ fontSize: 12, color: 'var(--red)' }}>{otUnlockError}</span>}
            </div>
            {otUnlocks.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {otUnlocks.map(u => (
                  <div key={u.id} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, padding: '3px 8px 3px 10px', borderRadius: 20, border: '1px solid var(--border)', background: 'color-mix(in srgb, var(--amber) 10%, var(--surface))' }}>
                    <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>{u.date}</span>
                    <button onClick={() => revokeOtUnlock(u.date)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 11, padding: '0 2px', lineHeight: 1 }} title="Revoke unlock">✕</button>
                  </div>
                ))}
              </div>
            )}
          </div>
          {/* File OT on behalf */}
          <div className="card">
            <div className="card-title" style={{ marginBottom: 4 }}>File OT on Behalf</div>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
              Submit and auto-approve an overtime request for this employee. Use this when the team member was unable to file it themselves.
            </p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 500 }}>Date</label>
                <input
                  type="date"
                  value={fileOtDate}
                  onChange={e => { setFileOtDate(e.target.value); setFileOtError(''); setFileOtSuccess('') }}
                  style={{ fontSize: 12, padding: '4px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)' }}
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <label style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 500 }}>OT Hours</label>
                <select
                  value={fileOtHours}
                  onChange={e => { setFileOtHours(e.target.value); setFileOtError(''); setFileOtSuccess('') }}
                  style={{ fontSize: 12, padding: '4px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)', cursor: 'pointer' }}
                >
                  <option value="">— hrs —</option>
                  {[0.5,1,1.5,2,2.5,3,3.5,4,4.5,5,5.5,6,6.5,7,7.5,8].map(h => (
                    <option key={h} value={h}>{h}h</option>
                  ))}
                </select>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 160 }}>
                <label style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 500 }}>Reason (optional)</label>
                <input
                  type="text"
                  value={fileOtReason}
                  onChange={e => setFileOtReason(e.target.value)}
                  placeholder="e.g. client event"
                  style={{ fontSize: 12, padding: '4px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)' }}
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', paddingTop: 20 }}>
                <button
                  disabled={!fileOtDate || !fileOtHours || fileOtSaving}
                  onClick={fileOtOnBehalf}
                  style={{ fontSize: 12, padding: '5px 14px', borderRadius: 5, border: 'none', background: 'var(--accent)', color: '#fff', cursor: 'pointer', fontWeight: 600, opacity: !fileOtDate || !fileOtHours ? 0.5 : 1, whiteSpace: 'nowrap' }}
                >
                  {fileOtSaving ? 'Filing…' : 'File OT'}
                </button>
              </div>
            </div>
            {fileOtError && <p style={{ fontSize: 12, color: 'var(--red)', marginTop: 8 }}>{fileOtError}</p>}
            {fileOtSuccess && <p style={{ fontSize: 12, color: 'var(--green)', marginTop: 8 }}>{fileOtSuccess}</p>}
          </div>
          <div style={{ display: 'flex', gap: 12 }}>
            <Link href="/dashboard/admin/employees" style={{ fontSize: 12, color: 'var(--accent)', textDecoration: 'none', fontWeight: 500 }}>← All Employees</Link>
            <Link href={`/dashboard/admin/employees/${emp.id}`} onClick={() => setTab('audit')} style={{ fontSize: 12, color: 'var(--text-muted)', textDecoration: 'none' }}>View Audit Trail →</Link>
          </div>
        </div>
      )}

      {/* ── Time Log ── */}
      {tab === 'time' && (
        <div className="card" style={{ padding: 0, overflow: 'visible' }}>
          <div style={{ padding: '14px 24px', borderBottom: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <div className="card-title" style={{ marginBottom: 0 }}>Time Log</div>
              <button onClick={openAddModal} style={{ fontSize: 12, padding: '5px 12px', borderRadius: 6, border: 'none', background: 'var(--accent)', color: '#fff', cursor: 'pointer', fontWeight: 600, whiteSpace: 'nowrap' }}>
                + Add Entry
              </button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button
                onClick={() => fetchPeriod(periodStart, periodEnd)}
                style={{ fontSize: 12, padding: '4px 10px', borderRadius: 5, border: '1px solid var(--border)', background: viewPeriodStart === periodStart && viewPeriodEnd === periodEnd ? 'var(--accent)' : 'var(--surface)', color: viewPeriodStart === periodStart && viewPeriodEnd === periodEnd ? '#fff' : 'var(--text-primary)', cursor: 'pointer', fontWeight: 500 }}
              >Current</button>
              {prevPeriodStart && (
                <button
                  onClick={() => fetchPeriod(prevPeriodStart, prevPeriodEnd!)}
                  style={{ fontSize: 12, padding: '4px 10px', borderRadius: 5, border: '1px solid var(--border)', background: viewPeriodStart === prevPeriodStart ? 'var(--accent)' : 'var(--surface)', color: viewPeriodStart === prevPeriodStart ? '#fff' : 'var(--text-primary)', cursor: 'pointer', fontWeight: 500 }}
                >Previous</button>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <input type="date" value={customFrom} onChange={e => setCustomFrom(e.target.value)} style={{ fontSize: 11, padding: '3px 6px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)' }} />
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>→</span>
                <input type="date" value={customTo} onChange={e => setCustomTo(e.target.value)} style={{ fontSize: 11, padding: '3px 6px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)' }} />
                <button onClick={() => fetchPeriod(customFrom, customTo)} disabled={!customFrom || !customTo} style={{ fontSize: 11, padding: '3px 8px', borderRadius: 5, border: 'none', background: 'var(--accent)', color: '#fff', cursor: 'pointer', opacity: !customFrom || !customTo ? 0.5 : 1 }}>Go</button>
              </div>
              <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 4 }}>
                {periodLoading ? 'Loading…' : `${viewPeriodStart} → ${viewPeriodEnd} · ${daysPresent} days · ${fmtH(Math.round(totalHours * 10) / 10)}`}
              </span>
            </div>
          </div>
          <div style={{ overflow: 'auto', maxHeight: '520px' }}>
            <table className="data-table" style={{ minWidth: '100%' }}>
              <thead style={{ position: 'sticky', top: 0, zIndex: 10, background: 'var(--surface)' }}>
                <tr>
                  <th>Date</th>
                  <th>
                    <div>Tag</div>
                    <select value={tagFilter} onChange={e => setTagFilter(e.target.value)} style={{ marginTop: 3, fontSize: 10, padding: '1px 3px', borderRadius: 3, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)', width: '100%' }}>
                      <option value="">All</option>
                      <option value="worked">Worked</option>
                      <option value="missing">Missing</option>
                      <option value="undertime">Undertime</option>
                      <option value="holiday_offset">Holiday Offset</option>
                      <option value="missing_clock_out">Missing Clock Out</option>
                      <option value="missing_clock_in">Missing Clock In</option>
                      <option value="holiday">Holiday</option>
                      <option value="paid_leave">Paid Leave</option>
                      <option value="unpaid_leave">Unpaid Leave</option>
                      <option value="off">Off</option>
                    </select>
                  </th>
                  <th>Clock In</th><th>Clock Out</th><th>Hours</th><th>OT</th><th>Approved OT</th><th>Note</th><th>Unlock (Edit + OT)</th><th></th>
                </tr>
              </thead>
              <tbody>
                {(() => {
                  const allDays = genDays(viewPeriodStart, viewPeriodEnd)
                  if (allDays.length === 0) return (
                    <tr><td colSpan={10} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 16px' }}>No days in this period.</td></tr>
                  )
                  const scheduleDays = parseScheduleDays(emp.shift_schedule)
                  const hMapYears = new Set(allDays.map(d => parseInt(d.split('-')[0])))
                  const hMap: Record<string, string> = {}
                  for (const y of hMapYears) Object.assign(hMap, companyHolidayMap(y))
                  const filteredDays = tagFilter
                    ? allDays.filter(date => {
                        const e = entries.find(en => en.date === date) ?? null
                        return computeDayTag(date, e, scheduleDays, leaveRequests, tagOverrides, !isHourly && !!hMap[date]) === tagFilter
                      })
                    : allDays
                  if (filteredDays.length === 0) return (
                    <tr><td colSpan={10} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 16px' }}>No entries match this filter.</td></tr>
                  )
                  return filteredDays.map(date => {
                    const entry = entries.find(e => e.date === date) ?? null
                    const tag = computeDayTag(date, entry, scheduleDays, leaveRequests, tagOverrides, !isHourly && !!hMap[date])
                    const leave = leaveRequests.find(r => r.status === 'approved' && r.start_date <= date && r.end_date >= date)
                    const otReq = otRequests.find(r => r.date === date)
                    const approvedOtForDate = otReq?.status === 'approved' ? (otReq.ot_hours ?? 0) : 0
                    const rawExcess = entry?.total_hours != null ? Math.max(0, entry.total_hours - 8) : 0
                    const ot = Math.max(0, rawExcess - approvedOtForDate)
                    return (
                      <tr key={date}>
                        <td style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>
                          {fmtDate(date)}
                          <span style={{ color: 'var(--text-muted)', fontSize: 11, marginLeft: 5 }}>{dayLabel(date)}</span>
                        </td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 11, fontWeight: 600, color: '#fff', background: TAG_COLOR[tag], borderRadius: 4, padding: '2px 7px', whiteSpace: 'nowrap' }}>
                              {TAG_LABEL[tag]}
                            </span>
                            <select
                              value=""
                              disabled={savingTag === date}
                              onChange={async ev => {
                                const val = ev.target.value
                                if (!val) return
                                await saveTagOverride(date, val === 'remove' ? null : val)
                              }}
                              style={{ fontSize: 11, border: '1px solid var(--border)', borderRadius: 4, padding: '2px 4px', background: 'var(--surface)', color: 'var(--accent)', cursor: 'pointer' }}
                            >
                              <option value="">change…</option>
                              {(['worked', 'undertime', 'holiday', 'holiday_offset', 'off', 'paid_leave', 'unpaid_leave', 'missing'] as const).filter(t => t !== tag).map(t => (
                                <option key={t} value={t}>{TAG_LABEL[t]}</option>
                              ))}
                              {tagOverrides.some(o => o.date === date) && <option value="remove">↩ Remove override</option>}
                            </select>
                            {(tag === 'paid_leave' || tag === 'unpaid_leave') && leave && (
                              <select
                                value={leave.leave_type ?? 'pto'}
                                disabled={savingLeaveType === leave.id}
                                onChange={async ev => { await saveLeaveType(leave.id, ev.target.value) }}
                                style={{ fontSize: 11, border: '1px solid var(--border)', borderRadius: 4, padding: '2px 4px', background: 'var(--surface)', color: 'var(--text-primary)' }}
                              >
                                {[['pto', 'Paid'], ['unpaid', 'Unpaid TO'], ['sick', 'Sick'], ['holiday', 'Holiday Adj.'], ['emergency', 'Emergency']].map(([v, l]) => (
                                  <option key={v} value={v}>{l}</option>
                                ))}
                              </select>
                            )}
                          </div>
                        </td>
                        <td style={{ fontSize: 12.5 }}>{entry?.clock_in ? fmtTime(entry.clock_in) : '—'}</td>
                        <td style={{ fontSize: 12.5 }}>
                          {entry ? (entry.clock_out ? fmtTime(entry.clock_out) : <span className="badge badge-amber">Missing</span>) : '—'}
                        </td>
                        <td style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: (entry?.total_hours ?? 0) > 8 ? 'var(--amber)' : 'var(--text-primary)' }}>
                          {fmtH(entry?.total_hours ?? null)}
                        </td>
                        <td style={{ fontVariantNumeric: 'tabular-nums', color: ot > 0 ? 'var(--amber)' : 'var(--text-muted)', fontWeight: ot > 0 ? 600 : 400 }}>
                          {ot > 0 ? `+${fmtH(ot)}` : '—'}
                        </td>
                        <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                          {approvedOtForDate > 0
                            ? <span style={{ fontWeight: 600, color: 'var(--green)' }}>{approvedOtForDate}h</span>
                            : <span style={{ color: 'var(--text-muted)' }}>—</span>
                          }
                        </td>
                        <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{entry?.is_edited ? 'edited' : '—'}</td>
                        <td>
                          {(() => {
                            const todayLA = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date())
                            if (date >= todayLA) return null
                            const unlock = otUnlocks.find(u => u.date === date)
                            if (unlock) return (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, padding: '2px 6px 2px 8px', borderRadius: 20, border: '1px solid var(--border)', background: 'color-mix(in srgb, var(--amber) 10%, var(--surface))', whiteSpace: 'nowrap' }}>
                                <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>Edit & OT unlocked</span>
                                <button onClick={() => revokeOtUnlock(date)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 11, padding: '0 2px', lineHeight: 1 }} title="Revoke">✕</button>
                              </div>
                            )
                            return (
                              <button
                                disabled={savingUnlockDate === date}
                                onClick={() => unlockOtDate(date)}
                                style={{ fontSize: 11, padding: '3px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--accent)', cursor: 'pointer', fontWeight: 500, whiteSpace: 'nowrap' }}
                              >{savingUnlockDate === date ? '…' : 'Unlock Edit & OT'}</button>
                            )
                          })()}
                        </td>
                        <td>
                          {entry && (
                            <button
                              onClick={() => openEdit(entry!)}
                              style={{ fontSize: 11, padding: '3px 8px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--accent)', cursor: 'pointer', fontWeight: 600 }}
                            >Edit</button>
                          )}
                        </td>
                      </tr>
                    )
                  })
                })()}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── Leave ── */}
      {tab === 'leave' && (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div className="card-title" style={{ marginBottom: 0, flex: 1 }}>Leave History</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {approvedLeave.length} approved · {pendingLeave.length} pending
            </div>
            <div className="tabs" style={{ marginBottom: 0 }}>
              {(['all', 'pending', 'approved', 'denied'] as const).map(s => (
                <button key={s} onClick={() => setLeaveStatus(s)} className={`tab-btn ${leaveStatus === s ? 'active' : ''}`} style={{ fontSize: 12, textTransform: 'capitalize' }}>
                  {s === 'all' ? `All (${leaveRequests.length})` : `${s.charAt(0).toUpperCase() + s.slice(1)} (${leaveRequests.filter(r => r.status === s).length})`}
                </button>
              ))}
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Type</th><th>Period</th><th>Days</th><th>Status</th><th>Submitted</th><th>Reason</th><th>Approver Note</th></tr>
              </thead>
              <tbody>
                {filteredLeave.length === 0
                  ? <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 16px' }}>No leave requests.</td></tr>
                  : filteredLeave.map(r => (
                    <tr key={r.id}>
                      <td>
                        <select
                          value={r.leave_type ?? 'pto'}
                          disabled={savingLeaveType === r.id}
                          onChange={async ev => { await saveLeaveType(r.id, ev.target.value) }}
                          style={{ fontSize: 11, border: '1px solid var(--border)', borderRadius: 4, padding: '2px 4px', background: 'var(--surface)', color: 'var(--accent)', fontWeight: 700, cursor: 'pointer' }}
                        >
                          {[['pto', 'Paid'], ['unpaid', 'Unpaid TO'], ['sick', 'Sick'], ['holiday', 'Holiday Adj.'], ['emergency', 'Emergency']].map(([v, l]) => (
                            <option key={v} value={v}>{l}</option>
                          ))}
                        </select>
                      </td>
                      <td style={{ fontSize: 12.5 }}>
                        {fmtDate(r.start_date)}{r.start_date !== r.end_date ? ` → ${fmtDate(r.end_date)}` : ''}
                        {r.is_half_day && <span className="badge badge-blue" style={{ marginLeft: 6 }}>Half</span>}
                      </td>
                      <td style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{r.days_requested}</td>
                      <td><span className={`badge ${STATUS_BADGE[r.status] ?? 'badge-gray'}`}>{r.status}</span></td>
                      <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{new Date(r.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</td>
                      <td style={{ fontSize: 12, color: 'var(--text-muted)', maxWidth: 180 }}>{r.reason ?? '—'}</td>
                      <td style={{ fontSize: 12, color: 'var(--text-muted)', maxWidth: 180 }}>{r.approver_note ?? '—'}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── Payroll / Payslips ── */}
      {tab === 'payroll' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {payslipHistory.length === 0 ? (
            <div className="card">
              <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>No payroll records found. Records are created when leave is approved for this employee.</p>
            </div>
          ) : (
            <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
              <div style={{ padding: '14px 24px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div className="card-title" style={{ marginBottom: 0 }}>Payroll History</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Sorted by period, newest first</div>
              </div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Pay Period</th>
                      <th>Monthly Salary</th>
                      <th>Leave Days</th>
                      <th>PTO Used</th>
                      <th>Deduction Days</th>
                      <th>Pay Deduction</th>
                      <th>Net Pay</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payslipHistory.map(p => (
                      <tr key={p.id}>
                        <td style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>
                          {p.pay_period_start} → {p.pay_period_end}
                        </td>
                        <td style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtMoney(p.monthly_salary)}</td>
                        <td style={{ fontVariantNumeric: 'tabular-nums', color: (p.leave_days ?? 0) > 0 ? 'var(--amber)' : 'var(--text-muted)' }}>{p.leave_days ?? 0} days</td>
                        <td style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--text-muted)' }}>{((p.pto_days_used ?? 0) * 8).toFixed(0)} hrs</td>
                        <td style={{ fontVariantNumeric: 'tabular-nums', color: (p.shortfall_days ?? 0) > 0 ? 'var(--red)' : 'var(--text-muted)' }}>{(p.shortfall_days ?? 0) > 0 ? `${p.shortfall_days} days` : '—'}</td>
                        <td style={{ fontVariantNumeric: 'tabular-nums', color: (p.shortfall_deduction ?? 0) > 0 ? 'var(--red)' : 'var(--text-muted)' }}>{(p.shortfall_deduction ?? 0) > 0 ? `-$${p.shortfall_deduction!.toFixed(2)}` : '—'}</td>
                        <td style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700, color: p.net_pay != null ? 'var(--green)' : 'var(--text-muted)' }}>{fmtMoney(p.net_pay)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Audit Trail ── */}
      {tab === 'audit' && (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <div style={{ padding: '14px 24px', borderBottom: '1px solid var(--border)' }}>
            <div className="card-title" style={{ marginBottom: 2 }}>Audit Trail</div>
            <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>All changes to this employee&apos;s record</p>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Action</th><th>Details</th><th>When</th></tr>
              </thead>
              <tbody>
                {auditLog.length === 0
                  ? <tr><td colSpan={3} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 16px' }}>No audit records.</td></tr>
                  : auditLog.map(a => (
                    <tr key={a.id}>
                      <td style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>{a.action.replace(/_/g, ' ')}</td>
                      <td style={{ fontSize: 12, color: 'var(--text-muted)', maxWidth: 340, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {Object.entries(a.details).map(([k, v]) => `${k}: ${v}`).join(' · ')}
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                        {new Date(a.performed_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: LA_TZ })}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── PTO Tab ── */}
      {tab === 'pto' && (() => {
        const ptoLeaves = leaveRequests.filter(r => r.status === 'approved' && r.leave_type === 'pto')
        type HItem = { date: string; kind: 'accrual' | 'used'; days: number; type?: string; note?: string; range?: string; balanceAfter: number }
        const sorted = [
          ...ptoAccrualHistory.map(e => ({ date: e.date, kind: 'accrual' as const, days: e.days, type: e.type, note: e.note })),
          ...ptoLeaves.map(l => ({ date: l.start_date, kind: 'used' as const, days: -l.days_requested, range: l.start_date === l.end_date ? l.start_date : `${l.start_date} → ${l.end_date}` })),
        ].sort((a, b) => a.date.localeCompare(b.date))
        // compute running balance oldest→newest, then reverse for display (most recent first)
        let running = pto
        const items: HItem[] = [...sorted].reverse().map(e => { const bal = running; running -= e.days; return { ...e, balanceAfter: bal } })
        const ptoDays = pto
        const ptoHours = Math.round(ptoDays * 8 * 10) / 10
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
              <div className="stat-card">
                <div className="stat-label">Current Balance</div>
                <div className="stat-value" style={{ fontSize: 22, color: ptoDays < 1 ? 'var(--red)' : ptoDays < 3 ? 'var(--amber)' : 'var(--green)' }}>
                  {ptoDays}<span className="stat-unit">d</span>
                  <span style={{ fontSize: 14, fontWeight: 400, color: 'var(--text-muted)', marginLeft: 6 }}>/ {ptoHours}h</span>
                </div>
              </div>
              <div className="stat-card">
                <div className="stat-label">PTO Used (All Time)</div>
                <div className="stat-value" style={{ fontSize: 22 }}>
                  {ptoLeaves.reduce((s, l) => s + l.days_requested, 0)}<span className="stat-unit">d</span>
                </div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Accrual Events</div>
                <div className="stat-value" style={{ fontSize: 22 }}>{ptoAccrualHistory.length}</div>
              </div>
            </div>
            <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
              <div style={{ padding: '14px 24px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div className="card-title" style={{ marginBottom: 2 }}>PTO Breakdown</div>
                  <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>How the balance reached {ptoDays} days — most recent first</p>
                </div>
              </div>
              {items.length === 0
                ? <p style={{ fontSize: 13, color: 'var(--text-muted)', padding: '24px 24px' }}>No PTO history yet.</p>
                : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr><th>Date</th><th>Type</th><th>Change</th><th>Balance After</th><th>Note / Range</th></tr>
                      </thead>
                      <tbody>
                        {items.map((e, i) => (
                          <tr key={i}>
                            <td style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{e.date}</td>
                            <td>
                              {e.kind === 'used'
                                ? <span style={{ fontSize: 11, fontWeight: 600, borderRadius: 4, padding: '2px 7px', background: 'rgba(239,68,68,0.12)', color: 'var(--red)' }}>PTO used</span>
                                : <span style={{ fontSize: 11, fontWeight: 600, borderRadius: 4, padding: '2px 7px', background: e.type === 'manual_adjustment' ? 'rgba(99,102,241,0.12)' : e.type === 'annual_reset' ? 'rgba(34,197,94,0.12)' : 'rgba(251,191,36,0.15)', color: e.type === 'manual_adjustment' ? 'var(--accent)' : e.type === 'annual_reset' ? 'var(--green)' : 'var(--amber)' }}>{e.type!.replace(/_/g, ' ')}</span>
                              }
                            </td>
                            <td style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600, color: e.days >= 0 ? 'var(--green)' : 'var(--red)', whiteSpace: 'nowrap' }}>{e.days > 0 ? '+' : ''}{e.days}d</td>
                            <td style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>{Math.round(e.balanceAfter * 100) / 100}d</td>
                            <td style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{e.range ?? e.note ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
            </div>
            {ptoLeaves.length > 0 && (
              <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                <div style={{ padding: '14px 24px', borderBottom: '1px solid var(--border)' }}>
                  <div className="card-title" style={{ marginBottom: 2 }}>Approved PTO Leaves</div>
                </div>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr><th>Date Range</th><th>Days</th><th>Status</th><th>Requested</th></tr>
                    </thead>
                    <tbody>
                      {ptoLeaves.map(l => (
                        <tr key={l.id}>
                          <td style={{ whiteSpace: 'nowrap' }}>{l.start_date === l.end_date ? fmtDate(l.start_date) : `${fmtDate(l.start_date)} – ${fmtDate(l.end_date)}`}</td>
                          <td style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{l.days_requested}d</td>
                          <td><span className={`badge ${STATUS_BADGE[l.status] ?? 'badge-gray'}`}>{l.status}</span></td>
                          <td style={{ color: 'var(--text-muted)', fontSize: 12 }}>{new Date(l.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: LA_TZ })}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )
      })()}

      {/* ── Add Time Entry Modal ── */}
      {showAddModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={e => { if (e.target === e.currentTarget) setShowAddModal(false) }}>
          <div className="card" style={{ width: '100%', maxWidth: 420, padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="card-title" style={{ marginBottom: 0 }}>Add Past Time Entry</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 5 }}>Date</label>
                <input
                  type="date"
                  value={addDate}
                  onChange={e => setAddDate(e.target.value)}
                  style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)', fontSize: 13, boxSizing: 'border-box' }}
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 5 }}>Clock In (LA time)</label>
                  <input
                    type="time"
                    value={addClockIn}
                    onChange={e => setAddClockIn(e.target.value)}
                    style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)', fontSize: 13, boxSizing: 'border-box' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 5 }}>Clock Out <span style={{ color: 'var(--text-muted)', textTransform: 'none', fontWeight: 400 }}>(optional)</span></label>
                  <input
                    type="time"
                    value={addClockOut}
                    onChange={e => setAddClockOut(e.target.value)}
                    style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)', fontSize: 13, boxSizing: 'border-box' }}
                  />
                </div>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 5 }}>Note <span style={{ color: 'var(--text-muted)', textTransform: 'none', fontWeight: 400 }}>(optional)</span></label>
                <input
                  type="text"
                  placeholder="e.g. employee forgot to clock in"
                  value={addNote}
                  onChange={e => setAddNote(e.target.value)}
                  style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)', fontSize: 13, boxSizing: 'border-box' }}
                />
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
                <input type="checkbox" checked={addSkipBreak} onChange={e => setAddSkipBreak(e.target.checked)} />
                <span>Skip lunch break deduction</span>
              </label>
            </div>
            {addError && <p style={{ fontSize: 12, color: 'var(--red)', margin: 0 }}>{addError}</p>}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setShowAddModal(false)} style={{ fontSize: 13, padding: '7px 16px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)', cursor: 'pointer' }}>
                Cancel
              </button>
              <button onClick={saveAdd} disabled={addSaving} style={{ fontSize: 13, padding: '7px 16px', borderRadius: 7, border: 'none', background: 'var(--accent)', color: '#fff', cursor: addSaving ? 'wait' : 'pointer', fontWeight: 600, opacity: addSaving ? 0.7 : 1 }}>
                {addSaving ? 'Adding…' : 'Add Entry'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Edit Time Entry Modal ── */}
      {editingEntry && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={e => { if (e.target === e.currentTarget) setEditingEntry(null) }}>
          <div className="card" style={{ width: '100%', maxWidth: 420, padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="card-title" style={{ marginBottom: 0 }}>Edit Time Entry</div>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{fmtDate(editingEntry.date)}</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 13 }}>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 5 }}>Clock In (LA time)</label>
                <input
                  type="datetime-local"
                  value={editClockIn}
                  onChange={e => setEditClockIn(e.target.value)}
                  style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)', fontSize: 13, boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 5 }}>Clock Out (LA time)</label>
                <input
                  type="datetime-local"
                  value={editClockOut}
                  onChange={e => setEditClockOut(e.target.value)}
                  style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)', fontSize: 13, boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 5 }}>Reason</label>
                <input
                  type="text"
                  placeholder="Admin correction"
                  value={editReason}
                  onChange={e => setEditReason(e.target.value)}
                  style={{ width: '100%', padding: '7px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)', fontSize: 13, boxSizing: 'border-box' }}
                />
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
                <input type="checkbox" checked={editSkipBreak} onChange={e => setEditSkipBreak(e.target.checked)} />
                <span>Skip lunch break deduction</span>
              </label>
            </div>
            {editError && <p style={{ fontSize: 12, color: 'var(--red)', margin: 0 }}>{editError}</p>}
            {deleteEntryError && <p style={{ fontSize: 12, color: 'var(--red)', margin: 0 }}>{deleteEntryError}</p>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={() => {
                  if (!editingEntry) return
                  if (!confirm(`Delete the time entry for ${fmtDate(editingEntry.date)}? This cannot be undone.`)) return
                  deleteEntry(editingEntry.id)
                }}
                disabled={!editingEntry || deletingEntryId === editingEntry?.id}
                style={{ fontSize: 13, padding: '7px 14px', borderRadius: 7, border: '1px solid var(--red)', background: 'transparent', color: 'var(--red)', cursor: 'pointer', fontWeight: 500 }}
              >
                {deletingEntryId === editingEntry?.id ? 'Deleting…' : 'Delete'}
              </button>
              <div style={{ flex: 1 }} />
              <button onClick={() => setEditingEntry(null)} style={{ fontSize: 13, padding: '7px 16px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-primary)', cursor: 'pointer' }}>
                Cancel
              </button>
              <button onClick={saveEdit} disabled={editSaving} style={{ fontSize: 13, padding: '7px 16px', borderRadius: 7, border: 'none', background: 'var(--accent)', color: '#fff', cursor: editSaving ? 'wait' : 'pointer', fontWeight: 600, opacity: editSaving ? 0.7 : 1 }}>
                {editSaving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
