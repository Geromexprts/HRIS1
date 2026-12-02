import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase'
import { laToday, isPayPeriodLocked } from '@/lib/dates'

function calcTotalHours(clockIn: string, clockOut: string, skipBreak = false) {
  const totalMs = new Date(clockOut).getTime() - new Date(clockIn).getTime()
  return Math.max(0, Math.round((totalMs / 3600000 - (skipBreak ? 0 : 1)) * 100) / 100)
}


export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const date = new URL(req.url).searchParams.get('date')
  if (!date) return NextResponse.json({ error: 'date required' }, { status: 400 })

  const { data } = await supabaseAdmin
    .from('time_entries')
    .select('total_hours, clock_out')
    .eq('employee_id', session.user.id)
    .eq('date', date)
    .maybeSingle()

  return NextResponse.json(data ?? null)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json()
  const { action } = body
  const employeeId = session.user.id
  const now = new Date().toISOString()
  const today = laToday()

  // Add a new time entry for a past unlocked date
  if (action === 'add_past') {
    const { date: pastDate, clock_in: pastClockIn, clock_out: pastClockOut, edit_note } = body
    if (!pastDate || !pastClockIn || !pastClockOut) {
      return NextResponse.json({ error: 'date, clock_in, and clock_out are required.' }, { status: 400 })
    }
    const { data: unlock } = await supabaseAdmin
      .from('ot_date_unlocks').select('id').eq('employee_id', employeeId).eq('date', pastDate).maybeSingle()
    if (!unlock) {
      return NextResponse.json({ error: 'Admin unlock required to add an entry for this date.' }, { status: 403 })
    }
    const { data: existing } = await supabaseAdmin
      .from('time_entries').select('id').eq('employee_id', employeeId).eq('date', pastDate).maybeSingle()
    if (existing) {
      return NextResponse.json({ error: 'An entry already exists for this date.' }, { status: 409 })
    }
    const { data: empRow } = await supabaseAdmin.from('employees').select('no_break_deduction').eq('id', employeeId).single()
    const totalHours = calcTotalHours(pastClockIn, pastClockOut, empRow?.no_break_deduction ?? false)
    const { data, error } = await supabaseAdmin
      .from('time_entries')
      .insert({ employee_id: employeeId, date: pastDate, clock_in: pastClockIn, clock_out: pastClockOut, total_hours: totalHours, is_edited: true, edit_note: edit_note ?? 'Employee added past entry' })
      .select().single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    await supabaseAdmin.from('audit_log').insert({
      employee_id: employeeId,
      action: 'time_entry_added',
      details: { entry_id: data.id, date: pastDate, clock_in: pastClockIn, clock_out: pastClockOut, total_hours: totalHours, added_by: session.user.email, edit_note: edit_note ?? null, source: 'employee_self_add_unlocked' },
    })
    const { data: admins } = await supabaseAdmin.from('employees').select('id').eq('role', 'admin').neq('id', employeeId)
    const { data: empName } = await supabaseAdmin.from('employees').select('name').eq('id', employeeId).single()
    if (admins?.length) {
      await supabaseAdmin.from('notifications').insert(
        admins.map(a => ({
          employee_id: a.id,
          title: 'Past Time Entry Added',
          body: `${empName?.name ?? session.user.email} added a time entry for ${pastDate}.`,
          link: `/dashboard/admin/employees/${employeeId}?tab=time`,
        }))
      )
    }
    return NextResponse.json(data, { status: 201 })
  }

  const { data: existing } = await supabaseAdmin
    .from('time_entries')
    .select('*')
    .eq('employee_id', employeeId)
    .eq('date', today)
    .single()

  if (action === 'clock_in') {
    if (existing) return NextResponse.json({ error: 'Already clocked in today' }, { status: 400 })

    // Enforce 8:00 AM earliest clock-in (10-min grace → 7:50 AM)
    const laParts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(new Date())
    const laH = parseInt(laParts.find(p => p.type === 'hour')?.value ?? '0')
    const laM = parseInt(laParts.find(p => p.type === 'minute')?.value ?? '0')
    const laMinutes = laH * 60 + laM
    if (laMinutes < 7 * 60 + 50) {
      const { data: empRow } = await supabaseAdmin
        .from('employees').select('early_clock_in').eq('id', employeeId).single()
      if (!empRow?.early_clock_in) {
        return NextResponse.json({ error: 'Clock-in is not available until 7:50 AM PST.' }, { status: 403 })
      }
    }

    const { data, error } = await supabaseAdmin
      .from('time_entries')
      .insert({ employee_id: employeeId, date: today, clock_in: now, breaks: [] })
      .select()
      .single()

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json(data)
  }

  if (!existing) return NextResponse.json({ error: 'No active entry for today' }, { status: 400 })

  if (action === 'clock_out') {
    const { data: empRow } = await supabaseAdmin
      .from('employees').select('no_break_deduction').eq('id', employeeId).single()
    const totalHours = calcTotalHours(existing.clock_in, now, empRow?.no_break_deduction ?? false)

    const { data, error } = await supabaseAdmin
      .from('time_entries')
      .update({ clock_out: now, total_hours: totalHours })
      .eq('id', existing.id)
      .select()
      .single()

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json(data)
  }

  if (action === 'resume') {
    if (!existing.clock_out) return NextResponse.json({ error: 'Not clocked out' }, { status: 400 })
    if (existing.date !== today) return NextResponse.json({ error: 'Cannot resume a previous day\'s entry.' }, { status: 400 })

    const { data, error } = await supabaseAdmin
      .from('time_entries')
      .update({ clock_out: null, total_hours: null })
      .eq('id', existing.id)
      .select()
      .single()

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json(data)
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}

// Edit an existing time entry — logs original values to audit_log before saving
export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { entryId, clock_in, clock_out, edit_note } = await req.json()

  if (!edit_note || !edit_note.trim()) {
    return NextResponse.json({ error: 'Reason for edit is required.' }, { status: 400 })
  }

  // Fetch the existing entry and verify ownership
  const { data: existing, error: fetchError } = await supabaseAdmin
    .from('time_entries')
    .select('*')
    .eq('id', entryId)
    .eq('employee_id', session.user.id)
    .single()

  if (fetchError || !existing) return NextResponse.json({ error: 'Entry not found' }, { status: 404 })

  // Past-date edits require admin unlock; check this first so an unlock can bypass the pay period lock
  const todayLA = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date())
  let hasAdminUnlock = false
  if (existing.date < todayLA) {
    const { data: unlock } = await supabaseAdmin
      .from('ot_date_unlocks')
      .select('id')
      .eq('employee_id', session.user.id)
      .eq('date', existing.date)
      .maybeSingle()

    if (!unlock) {
      return NextResponse.json({ error: 'Editing past time entries requires admin approval. Please contact your manager.' }, { status: 403 })
    }
    hasAdminUnlock = true
  }

  // Enforce pay period lock — but never block an active (not yet clocked out) entry,
  // and never block a date the admin has explicitly unlocked
  if (existing.clock_out && !hasAdminUnlock && isPayPeriodLocked(existing.date)) {
    return NextResponse.json({ error: 'This pay period is locked and cannot be edited.' }, { status: 403 })
  }

  // Log the original values to audit_log before overwriting
  await supabaseAdmin.from('audit_log').insert({
    employee_id: session.user.id,
    action: 'time_entry_edited',
    details: {
      entry_id: entryId,
      date: existing.date,
      original: { clock_in: existing.clock_in, clock_out: existing.clock_out, total_hours: existing.total_hours },
      updated: { clock_in, clock_out },
      edit_note: edit_note ?? null,
    },
  })

  // Recalculate total hours with edited times
  const { data: empRowEdit } = await supabaseAdmin
    .from('employees').select('no_break_deduction').eq('id', existing.employee_id).single()
  const totalHours = clock_in && clock_out
    ? calcTotalHours(clock_in, clock_out, empRowEdit?.no_break_deduction ?? false)
    : existing.total_hours

  const { data, error } = await supabaseAdmin
    .from('time_entries')
    .update({
      clock_in,
      clock_out,
      total_hours: totalHours,
      is_edited: true,
      edit_note: edit_note ?? null,
    })
    .eq('id', entryId)
    .select()
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  // Notify all admins when a past time entry is edited
  if (existing.date < todayLA) {
    const { data: empRow } = await supabaseAdmin.from('employees').select('name').eq('id', session.user.id).single()
    const { data: admins } = await supabaseAdmin.from('employees').select('id').eq('role', 'admin').neq('id', session.user.id)
    if (admins?.length) {
      await supabaseAdmin.from('notifications').insert(
        admins.map(a => ({
          employee_id: a.id,
          title: 'Past Time Entry Edited',
          body: `${empRow?.name ?? session.user.email} edited their time entry for ${existing.date}. Note: ${edit_note}`,
          link: `/dashboard/admin/employees/${session.user.id}?tab=time`,
        }))
      )
    }
  }

  return NextResponse.json(data)
}
