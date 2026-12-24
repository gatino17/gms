import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { api, toAbsoluteUrl } from '../lib/api'
import { useTenant } from '../lib/tenant'
import { FaBirthdayCake, FaVenus, FaMars } from 'react-icons/fa'
import {
  HiExclamationCircle,
  HiCalendar,
  HiRefresh,
  HiUserGroup,
  HiBookOpen,
  HiClock,
  HiSparkles,
  HiOutlineCurrencyDollar,
  HiOutlineOfficeBuilding,
  HiOutlineArrowRight,
  HiOutlineSearch,
  HiOutlineTrendingUp,
  HiOutlineX
} from 'react-icons/hi'

const toDDMMYYYY = (d?: string | null) => {
  if (!d) return '--/--'
  const parts = d.split('T')[0].split('-')
  if (parts.length !== 3) return d
  return `${parts[2]}/${parts[1]}/${parts[0]}`
}

type CourseListItem = {
  id: number
  name: string
  level?: string | null
  image_url?: string | null
  day_of_week?: number | null
  start_time?: string | null
  end_time?: string | null
  start_date?: string | null
  price?: number | null
  class_price?: number | null
  is_active?: boolean
  teacher_name?: string | null
  room_name?: string | null
}

type CourseStatusStudent = {
  id: number
  first_name: string
  last_name: string
  photo_url?: string | null
  email?: string | null
  gender?: string | null
  phone?: string | null
  notes?: string | null
  enrolled_since?: string | null
  renewal_date?: string | null
  email_ok?: boolean
  payment_status: 'activo' | 'pendiente'
  attendance_count?: number
  birthday_today?: boolean
}

type CourseStatusItem = {
  course: {
    id: number
    name: string
    level?: string | null
    start_time?: string | null
    end_time?: string | null
    price?: number | null
    class_price?: number | null
    image_url?: string | null
    day_of_week?: number | null
    start_date?: string | null
  }
  teacher?: { id: number; name: string } | null
  students: CourseStatusStudent[]
  counts: { total: number; female: number; male: number }
}

type Payment = {
  id: number
  student_id?: number | null
  course_id?: number | null
  amount: number
  method: 'cash' | 'card' | 'transfer' | string
  type: 'monthly' | 'single_class' | 'rental' | string
  reference?: string | null
  notes?: string | null
  payment_date: string // YYYY-MM-DD
  course_name?: string | null
  teacher_name?: string | null
}

type HighlightedStudent = {
  id: number
  name: string
  photo_url?: string | null
  months_paid: number
  attendance_rate?: number | null
  attended: number
  expected: number
  payment_status: string
}

const CL_TZ = 'America/Santiago'
const fmtCLP = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' })
const dayNames = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo']

function toYMDInTZ(d: Date, tz = CL_TZ): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d)
    .reduce<Record<string, string>>((acc, p) => {
      if (p.type !== 'literal') acc[p.type] = p.value
      return acc
    }, {})
  return `${parts.year}-${parts.month}-${parts.day}`
}

function dayInfoInTZ(tz = CL_TZ) {
  const tzNow = new Date(new Date().toLocaleString('en-US', { timeZone: tz }))
  const dow = (tzNow.getDay() + 6) % 7 // lunes = 0
  return {
    dow,
    label: dayNames[dow],
    ymd: toYMDInTZ(tzNow, tz),
  }
}

function countOperatingDaysLast30(tz = CL_TZ) {
  const todayYmd = toYMDInTZ(new Date(), tz)
  const [year, month, day] = todayYmd.split('-').map(Number)
  const end = new Date(year, (month || 1) - 1, day || 1)
  let count = 0

  for (let i = 0; i < 30; i += 1) {
    const current = new Date(end)
    current.setDate(end.getDate() - i)
    const dow = current.getDay()
    if (dow >= 1 && dow <= 6) count += 1
  }

  return count || 1
}

const methodLabel: Record<string, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transfer: 'Transferencia',
}

function cleanHistoricConcept(raw?: string | null) {
  if (!raw) return 'Concepto Vario'
  let text = String(raw)
  text = text.replace(/\[ProfesorHistorico:[^\]]+\]/gi, '').trim()
  text = text.replace(/\[CursoHistorico:[^\]]+\]/gi, '').trim()
  text = text.replace(/\s{2,}/g, ' ').trim()
  if (!text) return 'Concepto Vario'
  const normalized = text.toLowerCase()
  if (normalized.includes('matricula') && normalized.includes('incorporacion')) {
    return 'Matricula incorporacion'
  }
  if (normalized.includes('matricula')) return 'Matricula'
  return text
}

export default function DashboardPage() {
  const { tenantId } = useTenant()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [summary, setSummary] = useState<any>(null)
  const [highlightsOpen, setHighlightsOpen] = useState(false)
  const [highlightsLoading, setHighlightsLoading] = useState(false)
  const [highlightsError, setHighlightsError] = useState('')
  const [allHighlights, setAllHighlights] = useState<HighlightedStudent[]>([])
  const [highlightSearch, setHighlightSearch] = useState('')

  const openHighlights = async () => {
    setHighlightsOpen(true)
    setHighlightsLoading(true)
    setHighlightsError('')
    setHighlightSearch('')
    try {
      const res = await api.get('/api/pms/dashboard/highlights')
      setAllHighlights(res.data?.items || [])
    } catch (e: any) {
      setHighlightsError(e?.message || 'No se pudo cargar la lista de alumnos.')
    } finally {
      setHighlightsLoading(false)
    }
  }

  useEffect(() => {
    if (!highlightsOpen) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setHighlightsOpen(false)
    }
    window.addEventListener('keydown', onEscape)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onEscape)
    }
  }, [highlightsOpen])

  const load = async () => {
    if (tenantId == null) return
    setLoading(true)
    setError(null)
    try {
      const res = await api.get('/api/pms/dashboard/summary')
      setSummary(res.data)
    } catch (e: any) {
      setError(e?.message || 'No se pudieron cargar los datos')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [tenantId])

  const { label: todayLabel } = dayInfoInTZ(CL_TZ)
  const kpis = summary?.kpis
  const classesToday = summary?.classes_today || []
  const paymentsRecent = summary?.recent_payments || []
  const alerts = summary?.alerts || { pending_count: 0, birthdays: [], soon_end: [] }
  const attendances30d = summary?.attendance_30d || 0
  const highlightedStudents = summary?.highlighted_students || { total: 0, by_tier: { '3': 0, '6': 0, '12': 0 }, items: [] }
  const filteredHighlights = useMemo(() => {
    const query = highlightSearch.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    if (!query) return allHighlights
    return allHighlights.filter((student) =>
      student.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().includes(query)
    )
  }, [allHighlights, highlightSearch])
  const attendanceOperatingDays = countOperatingDaysLast30(CL_TZ)
  const attendanceDailyAverage = Math.round((attendances30d / attendanceOperatingDays) * 10) / 10

  const kpiData = [
    { label: 'Alumnos activos', mobileLabel: 'Alumnos', value: kpis?.active_students || 0, icon: <HiUserGroup />, color: 'fuchsia' },
    { label: 'Cursos activos', mobileLabel: 'Cursos', value: kpis?.active_courses || 0, icon: <HiBookOpen />, color: 'purple' },
    { label: 'Ingresos hoy', value: fmtCLP.format(kpis?.revenue_today || 0), icon: <HiOutlineCurrencyDollar />, color: 'emerald', mobileFull: true },
    { label: 'Ingresos mes', value: fmtCLP.format(kpis?.revenue_month || 0), icon: <HiOutlineTrendingUp />, color: 'indigo', mobileFull: true },
  ]

  return (
    <div className="space-y-10 animate-in fade-in duration-700 pb-20 px-0 sm:px-0">
      {/* Header Section */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-6 px-0 sm:px-4">
        <div className="space-y-1 text-center sm:text-left">
          <div className="flex items-center justify-center sm:justify-start gap-3">
             <span className="text-[9px] md:text-[10px] font-black text-fuchsia-600 uppercase tracking-widest bg-fuchsia-50 px-3 py-1 rounded-full">Resumen</span>
             <div className="h-1 w-1 rounded-full bg-gray-300" />
             <span className="text-[9px] md:text-[10px] font-black text-fuchsia-600 md:text-gray-400 uppercase tracking-widest">{todayLabel}</span>
          </div>
          <h1 className="text-3xl md:text-3xl font-black text-gray-900 tracking-tight">Panel de Control</h1>
          <p className="text-gray-500 font-medium text-sm md:text-base">Bienvenido a tu gestión diaria.</p>
        </div>
        <div className="flex flex-col xs:flex-row items-center gap-3 md:gap-4 w-full sm:w-auto">
          <button 
            onClick={load} 
            className="w-full xs:flex-1 sm:w-auto flex items-center justify-center gap-2 px-6 py-3.5 rounded-2xl bg-white text-gray-600 font-black text-[10px] md:text-xs uppercase tracking-widest border border-gray-100 shadow-sm hover:bg-gray-50 transition-all active:scale-95"
          >
            <HiRefresh className={loading ? 'animate-spin' : ''} />
            Actualizar
          </button>
        </div>
      </div>

      {error && (
        <div className="p-6 rounded-[32px] bg-rose-50 text-rose-700 border border-rose-100 flex items-center gap-4 text-sm font-bold animate-in shake duration-500">
          <HiExclamationCircle className="text-2xl" />
          {error}
        </div>
      )}

      {/* KPI Section */}
      <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-4 gap-3 md:gap-6 px-0 sm:px-4">
        {kpiData.map((k, idx) => (
          <div key={idx} className={`group bg-white rounded-[24px] md:rounded-[32px] p-4 md:p-5 border border-gray-100 shadow-sm hover:shadow-2xl hover:border-fuchsia-100 transition-all duration-500 relative overflow-hidden ${k.mobileFull ? 'col-span-2 sm:col-span-1' : ''}`}>
            <div className="relative flex items-center gap-4">
              <div className={`w-10 h-10 md:w-12 md:h-12 rounded-xl md:rounded-2xl bg-${k.color}-50 text-${k.color}-600 flex items-center justify-center text-xl md:text-2xl transition-all duration-500 group-hover:scale-110 shrink-0 ${k.color === 'purple' ? 'shadow-lg shadow-purple-200/70 ring-1 ring-purple-100' : ''}`}>
                {k.icon}
              </div>
              <div className="min-w-0">
                <div className="text-[8px] md:text-[9px] font-black text-gray-800 md:text-gray-400 uppercase tracking-widest truncate">
                  <span className="md:hidden">{k.mobileLabel || k.label}</span>
                  <span className="hidden md:inline">{k.label}</span>
                </div>
                <div className="text-lg md:text-2xl font-black text-gray-900 tracking-tight truncate leading-none mt-1">{k.value}</div>
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-8">
        {/* Main Column */}
        <div className="xl:col-span-8 space-y-6">
          {/* Clases de hoy */}
          <section className="bg-white rounded-[28px] md:rounded-[32px] border border-gray-100 shadow-sm overflow-hidden">
            <div className="px-5 md:px-8 py-5 md:py-6 border-b border-gray-50 flex items-center justify-between bg-gray-50/30">
              <div className="flex items-center gap-3 md:gap-4">
                <div className="w-10 h-10 md:w-12 md:h-12 rounded-xl md:rounded-2xl bg-fuchsia-100 text-fuchsia-600 flex items-center justify-center">
                  <HiCalendar className="text-xl md:text-2xl" />
                </div>
                <div>
                  <h2 className="text-lg md:text-xl font-black text-gray-900 tracking-tight">Clases de hoy</h2>
                  <p className="text-[9px] md:text-xs text-gray-400 font-bold uppercase tracking-widest">{classesToday.length} Sesiones</p>
                </div>
              </div>
              <Link to="/calendar" className="text-[9px] md:text-[10px] font-black text-fuchsia-600 uppercase tracking-widest hover:text-fuchsia-700 transition-colors bg-fuchsia-50 px-3 md:px-4 py-2 rounded-full">Ver Todo</Link>
            </div>
            
            <div className="p-5 md:p-8">
              {classesToday.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-gray-300">
                  <HiClock className="text-5xl mb-4 opacity-20" />
                  <p className="font-black uppercase tracking-widest text-[9px]">No hay clases hoy</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-5">
                  {classesToday.map((c: any) => (
                    <div key={c.id} className="group p-3 md:p-4 rounded-2xl md:rounded-[28px] border border-gray-50 bg-gray-50/30 hover:bg-white hover:border-fuchsia-200 hover:shadow-xl transition-all duration-500 flex gap-3 md:gap-4 items-center cursor-pointer">
                      <div className="relative flex-shrink-0">
                        {c.image_url ? (
                          <img src={toAbsoluteUrl(c.image_url)} alt={c.name} className="w-14 h-14 md:w-16 md:h-16 rounded-xl md:rounded-2xl object-cover border-2 md:border-3 border-white shadow-md" />
                        ) : (
                          <div className="w-14 h-14 md:w-16 md:h-16 rounded-xl md:rounded-2xl bg-gradient-to-br from-gray-100 to-gray-200 border-2 md:border-3 border-white flex items-center justify-center text-gray-400 text-lg md:text-xl shadow-md">
                            {c.name[0]}
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-col gap-1 md:gap-2">
                          <h3 className="text-sm md:text-lg font-black text-gray-900 truncate group-hover:text-fuchsia-600 transition-colors leading-tight">{c.name}</h3>
                          <div className="flex items-center gap-1.5 md:gap-2 text-[10px] md:text-xs font-bold text-gray-500">
                            <span className="bg-white px-2 py-0.5 md:px-3 md:py-1 rounded-lg border border-gray-100 text-fuchsia-600 font-black">
                               {(c.start_time || '').slice(0, 5)}
                            </span>
                            <span className="text-gray-300">/</span>
                            <span className="bg-white px-2 py-0.5 md:px-3 md:py-1 rounded-lg border border-gray-100 text-gray-600 font-black">
                               {(c.end_time || '').slice(0, 5)}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 text-[9px] md:text-[10px] font-black text-gray-400 uppercase tracking-widest truncate">
                            <HiUserGroup size={12} className="text-fuchsia-400" />
                            <span className="truncate">{c.teacher_name || 'Sin profesor'}</span>
                          </div>
                          <div className="flex items-center gap-3 mt-1 pt-1 border-t border-gray-100/50">
                            <div className="flex items-center gap-1">
                               <span className="text-[10px] font-black text-gray-900">{c.total_students || 0}</span>
                               <span className="text-[8px] font-bold text-gray-400 uppercase tracking-tighter">Tot</span>
                            </div>
                            <div className="flex items-center gap-1">
                               <FaVenus className="text-pink-400" size={10} />
                               <span className="text-[10px] font-black text-pink-600">{c.female_students || 0}</span>
                            </div>
                            <div className="flex items-center gap-1">
                               <FaMars className="text-blue-400" size={10} />
                               <span className="text-[10px] font-black text-blue-600">{c.male_students || 0}</span>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Pagos Recientes */}
          <section className="bg-white rounded-[28px] md:rounded-[32px] border border-gray-100 shadow-sm overflow-hidden">
            <div className="px-5 md:px-8 py-5 md:py-6 border-b border-gray-50 flex items-center justify-between bg-gray-50/30">
              <div className="flex items-center gap-3 md:gap-4">
                <div className="w-10 h-10 md:w-12 md:h-12 rounded-xl md:rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center">
                  <HiOutlineCurrencyDollar className="text-xl md:text-2xl" />
                </div>
                <div>
                  <h2 className="text-lg md:text-xl font-black text-gray-900 tracking-tight">Actividad Reciente</h2>
                  <p className="text-[9px] md:text-xs text-gray-400 font-bold uppercase tracking-widest">Finanzas</p>
                </div>
              </div>
              <Link to="/payments" className="inline-flex items-center gap-2 text-[9px] md:text-[10px] font-black text-emerald-700 uppercase tracking-widest hover:text-white transition-all bg-emerald-50 border border-emerald-100 hover:bg-emerald-600 px-3 md:px-4 py-2 rounded-full shadow-sm hover:shadow-lg hover:shadow-emerald-200/60">Ver Más</Link>
            </div>

            <div className="p-5 md:p-8">
              {paymentsRecent.length === 0 ? (
                <div className="text-center py-10 text-gray-300 font-black uppercase tracking-widest text-[10px] italic">Sin movimientos recientes</div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:gap-4">
                  {paymentsRecent.slice(0, 6).map((p: any) => (
                    <div key={p.id} className="p-3 md:p-4 rounded-xl md:rounded-[20px] border border-gray-50 hover:border-emerald-100 hover:bg-emerald-50/20 transition-all flex items-center justify-between gap-3 md:gap-4 group">
                      <div className="flex items-center gap-3 md:gap-5 min-w-0">
                        <div className="w-10 h-10 md:w-12 md:h-12 rounded-xl md:rounded-2xl bg-white border border-gray-100 text-emerald-600 flex items-center justify-center font-black text-xs md:text-sm shadow-sm group-hover:scale-110 transition-transform">
                          {p.method?.[0].toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs md:text-sm font-black text-gray-900 group-hover:text-emerald-600 transition-colors truncate">
                            {cleanHistoricConcept(p.course_name || p.reference)}
                          </div>
                          {p.student_name && (
                            <div className="text-[9px] md:text-[10px] font-bold text-gray-500 truncate">
                              Alumno: {p.student_name}
                            </div>
                          )}
                          <div className="text-[8px] md:text-[10px] font-black text-gray-400 uppercase tracking-widest mt-0.5 truncate">
                             {methodLabel[p.method] || p.method}
                          </div>
                        </div>
                      </div>
                      <div className="text-right flex-shrink-0">
                        <div className="text-sm md:text-lg font-black text-gray-900">{fmtCLP.format(Number(p.amount || 0))}</div>
                        <div className="text-[8px] md:text-[10px] font-bold text-gray-400 uppercase tracking-widest mt-0.5">{(p.payment_date || '').split('-').reverse().slice(0,2).join('/')}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

            </div>
          </section>
        </div>

        {/* Sidebar Column */}
        <div className="xl:col-span-4 space-y-8">
          {/* Alertas */}
          <section className="bg-gradient-to-br from-rose-50/80 to-white rounded-[32px] border border-rose-100 shadow-xl shadow-rose-100/20 overflow-hidden relative group">
            <div className="absolute top-0 right-0 w-32 h-32 bg-rose-500/5 rounded-full -mr-16 -mt-16 blur-2xl group-hover:bg-rose-500/10 transition-all" />
            
            <div className="px-6 py-6 border-b border-rose-100/50 flex items-center justify-between gap-4 bg-rose-100/20 backdrop-blur-sm">
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-rose-500 text-white flex items-center justify-center shadow-lg shadow-rose-200 shrink-0">
                   <HiExclamationCircle className="text-2xl" />
                </div>
                <div className="min-w-0">
                   <h2 className="text-lg font-black text-rose-900 tracking-tight">Pendientes</h2>
                   <p className="text-[9px] font-bold text-rose-600/60 uppercase tracking-widest">Seguimiento</p>
                </div>
              </div>
              <Link to="/course-status?view=pending" className="shrink-0 text-[9px] md:text-[10px] font-black text-rose-700 uppercase tracking-widest hover:text-white transition-all bg-rose-50 border border-rose-100 hover:bg-rose-600 px-3 md:px-4 py-2 rounded-full shadow-sm hover:shadow-lg hover:shadow-rose-200/60">Ver Todo</Link>
            </div>
            
            <div className="p-6 space-y-6">
              {/* Pagos pendientes */}
              <div className="space-y-4">
                <div className="flex items-center justify-between px-2">
                  <div className="text-[10px] font-black text-rose-400 uppercase tracking-[0.2em]">Pendientes</div>
                  <span className="px-3 py-1 rounded-full bg-rose-600 text-white text-[10px] font-black shadow-lg shadow-rose-200">{alerts.pending_count}</span>
                </div>
                {!alerts.pending_preview || alerts.pending_preview.length === 0 ? (
                   <p className="text-xs text-gray-400 italic text-center py-4">Todo al día</p>
                ) : (
                  <div className="space-y-3">
                    {alerts.pending_preview.map((p: any, idx: number) => (
                      <div key={idx} className="p-4 rounded-2xl bg-rose-50/30 border border-rose-100/30 flex items-center justify-between group cursor-pointer hover:bg-rose-50 transition-all">
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-black text-gray-900 truncate">{p.student}</div>
                          <div className="text-[10px] font-bold text-rose-600/70 mt-0.5 truncate uppercase tracking-widest">{p.course}</div>
                        </div>
                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <div className="text-[9px] font-black text-rose-500 bg-rose-100/50 px-2 py-0.5 rounded-lg">
                            {p.end_date ? `Venció: ${toDDMMYYYY(p.end_date)}` : 'Clase suelta'}
                          </div>
                          <HiOutlineArrowRight className="text-rose-400 opacity-0 group-hover:opacity-100 transition-all" size={12} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

            </div>
          </section>

	          {/* Cumpleaños */}
	          <section className="bg-gradient-to-br from-amber-50 via-rose-50 to-fuchsia-50 rounded-[32px] border border-amber-200/70 shadow-xl shadow-amber-100/30 overflow-hidden relative group">
            <div className="absolute top-0 right-0 w-32 h-32 bg-fuchsia-500/10 rounded-full -mr-16 -mt-16 blur-2xl group-hover:bg-amber-400/20 transition-all" />
            
            <div className="px-6 py-6 border-b border-amber-200/50 flex items-center gap-4 bg-gradient-to-r from-amber-100/60 via-rose-100/40 to-fuchsia-100/40 backdrop-blur-sm">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-amber-400 via-orange-500 to-fuchsia-500 text-white flex items-center justify-center shadow-lg shadow-orange-200">
                 <FaBirthdayCake className="text-xl" />
              </div>
              <div>
                 <h2 className="text-lg font-black text-rose-900 tracking-tight">Cumpleaños</h2>
                 <p className="text-[9px] font-bold text-rose-700/70 uppercase tracking-widest">Celebraciones de hoy</p>
              </div>
            </div>

            <div className="p-6">
              {alerts.birthdays.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 text-rose-300">
                   <p className="text-[10px] font-black uppercase tracking-widest italic">Nadie cumple hoy</p>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {alerts.birthdays.map((n: string, i: number) => (
                    <div key={i} className="px-4 py-3 rounded-2xl bg-white/90 border border-amber-200 text-rose-700 text-xs font-black shadow-sm flex items-center gap-2 animate-in zoom-in duration-500" style={{ animationDelay: `${i*100}ms` }}>
                       <FaBirthdayCake className="text-rose-500 shrink-0" size={14} />
                       {n}
                    </div>
                  ))}
                </div>
              )}
	            </div>
	          </section>

	          {/* Alumnos destacados */}
	          <section className="bg-white rounded-[32px] border border-gray-100 shadow-xl shadow-gray-100/40 overflow-hidden relative group">
	            <div className="absolute -right-10 -top-10 h-28 w-28 rounded-full bg-fuchsia-500/10 blur-2xl group-hover:bg-fuchsia-500/20 transition-all" />
	            <div className="px-6 py-6 border-b border-gray-50 flex items-center justify-between bg-gradient-to-r from-gray-950 to-gray-900">
	              <div className="flex items-center gap-4">
	                <div className="w-10 h-10 rounded-xl bg-fuchsia-500 text-white flex items-center justify-center shadow-lg shadow-fuchsia-500/25">
	                  <HiSparkles className="text-xl" />
	                </div>
	                <div>
	                  <h2 className="text-lg font-black text-white tracking-tight">Alumnos destacados</h2>
	                  <p className="text-[9px] font-bold text-fuchsia-200 uppercase tracking-widest">Meses pagados + asistencia</p>
	                </div>
	              </div>
	              <div className="text-right">
	                <div className="text-3xl font-black text-white leading-none">{highlightedStudents.total || 0}</div>
	                <div className="mt-1 text-[8px] font-black uppercase tracking-widest text-zinc-400">3M+ pagados</div>
	              </div>
	            </div>

	            <div className="p-6 space-y-5">
	              <div className="grid grid-cols-3 gap-2">
	                {[
	                  ['3M+', highlightedStudents.by_tier?.['3'] || 0, 'Pagados'],
	                  ['6M+', highlightedStudents.by_tier?.['6'] || 0, 'Pagados'],
	                  ['12M+', highlightedStudents.by_tier?.['12'] || 0, 'Pagados'],
	                ].map(([label, value, caption]) => (
	                  <div key={label} className="rounded-2xl border border-gray-100 bg-gray-50 px-3 py-3 text-center">
	                    <div className="text-sm font-black text-fuchsia-600">{label}</div>
	                    <div className="mt-1 text-xl font-black text-gray-950">{value}</div>
	                    <div className="mt-0.5 text-[8px] font-black uppercase tracking-widest text-gray-400">{caption}</div>
	                  </div>
	                ))}
	              </div>

	              {!highlightedStudents.items?.length ? (
	                <div className="rounded-2xl border border-dashed border-gray-200 bg-gray-50 py-8 text-center">
	                  <p className="text-[10px] font-black uppercase tracking-widest text-gray-400">Aún no hay alumnos con 3M pagados</p>
	                  <p className="mt-2 px-6 text-xs font-bold text-gray-500">Los meses se cuentan por períodos pagados y completados. La asistencia se muestra aparte.</p>
	                </div>
	              ) : (
	                <div className="space-y-3">
	                  {highlightedStudents.items.slice(0, 5).map((student: any) => (
	                    <Link key={student.id} to={`/students/${student.id}`} className="group/student flex items-center gap-3 rounded-2xl border border-gray-100 bg-white px-3 py-3 shadow-sm hover:border-fuchsia-200 hover:bg-fuchsia-50/40 transition-all">
	                      <div className="h-11 w-11 rounded-2xl overflow-hidden bg-fuchsia-50 text-fuchsia-600 flex items-center justify-center font-black shrink-0 border border-fuchsia-100">
	                        {student.photo_url ? (
	                          <img src={toAbsoluteUrl(student.photo_url)} alt={student.name} className="h-full w-full object-cover" />
	                        ) : (
	                          student.name?.slice(0, 2).toUpperCase()
	                        )}
	                      </div>
	                      <div className="min-w-0 flex-1">
	                        <div className="text-sm font-black text-gray-950 truncate group-hover/student:text-fuchsia-700">{student.name}</div>
	                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
	                          <span className="rounded-full bg-fuchsia-50 px-2 py-0.5 text-[8px] font-black uppercase tracking-widest text-fuchsia-700 border border-fuchsia-100">{student.months_paid}M pagados</span>
	                          <span className={`rounded-full px-2 py-0.5 text-[8px] font-black uppercase tracking-widest border ${student.payment_status === 'Al dia' ? 'bg-emerald-50 text-emerald-700 border-emerald-100' : 'bg-rose-50 text-rose-700 border-rose-100'}`}>{student.payment_status === 'Al dia' ? 'Al día' : 'Pendiente'}</span>
	                        </div>
	                      </div>
	                      <div className="text-right shrink-0">
	                        <div className="text-sm font-black text-gray-950">{student.attendance_rate == null ? '--' : `${Math.round(student.attendance_rate)}%`}</div>
	                        <div className="text-[8px] font-black uppercase tracking-widest text-gray-400">Asistencia {student.attended}/{student.expected}</div>
	                      </div>
	                    </Link>
	                  ))}
	                </div>
	              )}
	              {highlightedStudents.total > highlightedStudents.items.length && (
	                <button
	                  type="button"
	                  onClick={openHighlights}
	                  className="w-full rounded-2xl border border-fuchsia-100 bg-fuchsia-50 px-4 py-3 text-xs font-black text-fuchsia-700 transition-colors hover:bg-fuchsia-100"
	                >
	                  Ver todos los alumnos destacados ({highlightedStudents.total})
	                </button>
	              )}
	            </div>
	          </section>

	          {/* Estadísticas 30D */}
	          <section className="rounded-[32px] border border-gray-100 bg-white p-6 md:p-7 shadow-xl shadow-gray-100/40 relative overflow-hidden group mx-4 md:mx-0">
	            <div className="absolute -right-16 -top-16 h-36 w-36 rounded-full bg-fuchsia-500/10 blur-3xl group-hover:bg-fuchsia-500/20 transition-all" />
	            <div className="absolute -left-12 bottom-0 h-28 w-28 rounded-full bg-zinc-900/5 blur-2xl" />
	            <div className="relative space-y-5">
	              <div className="flex items-center justify-between gap-4">
	                <div className="flex items-center gap-3">
	                  <div className="w-11 h-11 rounded-2xl bg-gray-950 text-white flex items-center justify-center shadow-lg shadow-gray-200">
	                    <HiSparkles className="text-fuchsia-400 text-xl" />
	                  </div>
	                  <div>
	                    <h2 className="text-lg font-black text-gray-950 tracking-tight">Asistencias 30D</h2>
	                    <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Actividad registrada</p>
	                  </div>
	                </div>
	                <div className="rounded-2xl bg-fuchsia-50 px-3 py-2 text-right border border-fuchsia-100">
	                  <div className="text-lg font-black text-fuchsia-700">{attendanceDailyAverage}</div>
	                  <div className="text-[8px] font-black uppercase tracking-widest text-fuchsia-500">Diaria</div>
	                </div>
	              </div>

	              <div className="rounded-[28px] bg-gradient-to-br from-gray-950 via-gray-900 to-black px-5 py-5 text-white shadow-2xl shadow-gray-200/80">
	                <div className="flex items-end justify-between gap-4">
	                  <div>
	                    <div className="text-5xl font-black tracking-tight leading-none">{attendances30d}</div>
	                    <p className="mt-2 text-[10px] font-black uppercase tracking-widest text-zinc-400">Registros totales</p>
	                  </div>
	                  <div className="text-right">
	                    <div className="text-2xl font-black text-fuchsia-300">{attendanceDailyAverage}</div>
	                    <p className="mt-1 text-[8px] font-black uppercase tracking-widest text-zinc-500">Asistencia diaria</p>
	                  </div>
	                </div>
	                <div className="mt-5 h-2.5 w-full rounded-full bg-white/10 overflow-hidden">
	                  <div className="h-full rounded-full bg-gradient-to-r from-fuchsia-500 via-purple-500 to-white shadow-[0_0_20px_rgba(217,70,239,0.45)] transition-all duration-1000" style={{ width: `${Math.min(100, (attendances30d / 300) * 100)}%` }} />
	                </div>
	              </div>
	            </div>
	          </section>
        </div>
      </div>
      {highlightsOpen && createPortal(
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-gray-950/75 p-3 backdrop-blur-sm sm:p-6"
          onMouseDown={(event) => { if (event.target === event.currentTarget) setHighlightsOpen(false) }}
        >
          <div role="dialog" aria-modal="true" aria-label="Alumnos destacados" className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-2xl flex-col overflow-hidden rounded-[28px] bg-white shadow-2xl sm:max-h-[calc(100dvh-3rem)]">
            <div className="flex shrink-0 items-start justify-between gap-4 bg-gradient-to-r from-gray-950 to-gray-900 px-5 py-5 text-white sm:px-7">
              <div>
                <p className="text-[10px] font-black uppercase tracking-widest text-fuchsia-300">Seguimiento de alumnos</p>
                <h2 className="mt-1 text-xl font-black">Alumnos destacados</h2>
                <p className="mt-1 text-xs text-gray-300">{highlightedStudents.total} alumnos con 3M+ pagados. La asistencia se muestra aparte.</p>
              </div>
              <button type="button" aria-label="Cerrar" onClick={() => setHighlightsOpen(false)} className="rounded-xl bg-white/10 p-2 text-white transition-colors hover:bg-white/20">
                <HiOutlineX className="h-5 w-5" />
              </button>
            </div>
            <div className="shrink-0 border-b border-gray-100 px-5 py-4 sm:px-7">
              <label className="flex items-center gap-3 rounded-2xl border border-gray-200 bg-gray-50 px-4 py-3 focus-within:border-fuchsia-400">
                <HiOutlineSearch className="h-5 w-5 shrink-0 text-gray-400" />
                <input
                  autoFocus
                  type="search"
                  value={highlightSearch}
                  onChange={(event) => setHighlightSearch(event.target.value)}
                  placeholder="Buscar alumno por nombre..."
                  className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-gray-950 outline-none placeholder:text-gray-400"
                />
              </label>
            </div>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-5 py-4 sm:px-7">
              {highlightsLoading ? (
                <p className="py-10 text-center text-sm font-semibold text-gray-500">Cargando alumnos...</p>
              ) : highlightsError ? (
                <p className="py-10 text-center text-sm font-semibold text-rose-600">{highlightsError}</p>
              ) : filteredHighlights.length === 0 ? (
                <p className="py-10 text-center text-sm font-semibold text-gray-500">No se encontraron alumnos.</p>
              ) : filteredHighlights.map((student) => (
                <Link
                  key={student.id}
                  to={`/students/${student.id}`}
                  onClick={() => setHighlightsOpen(false)}
                  className="flex items-center gap-3 rounded-2xl border border-gray-100 bg-white p-3 transition-colors hover:border-fuchsia-200 hover:bg-fuchsia-50/40"
                >
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-fuchsia-100 bg-fuchsia-50 font-black text-fuchsia-600">
                    {student.photo_url ? <img src={toAbsoluteUrl(student.photo_url)} alt="" className="h-full w-full object-cover" /> : student.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-black text-gray-950">{student.name}</p>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      <span className="rounded-full border border-fuchsia-100 bg-fuchsia-50 px-2 py-0.5 text-[9px] font-black text-fuchsia-700">{student.months_paid}M pagados</span>
                      <span className={`rounded-full border px-2 py-0.5 text-[9px] font-black ${student.payment_status === 'Al dia' ? 'border-emerald-100 bg-emerald-50 text-emerald-700' : 'border-rose-100 bg-rose-50 text-rose-700'}`}>
                        {student.payment_status === 'Al dia' ? 'Al día' : 'Pendiente'}
                      </span>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-sm font-black text-gray-950">{student.attendance_rate == null ? '--' : `${Math.round(student.attendance_rate)}%`}</p>
                    <p className="text-[9px] font-bold text-gray-400">Asistencia</p>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}



