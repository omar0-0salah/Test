/** Minimal bilingual strings + RTL handling for the patient-facing status page. */

export type Lang = 'ar' | 'en';

export const strings = {
  ar: {
    title: 'حالة العيادة',
    nowServing: 'يتم الكشف الآن على رقم',
    waiting: 'في الانتظار',
    onTime: 'العيادة في موعدها',
    behind: (m: number) => `العيادة متأخرة حوالي ${m} دقيقة`,
    yourTurn: 'موعدك المتوقع',
    peopleAhead: (n: number) => `${n} قبلك في الانتظار`,
    position: 'رقمك',
    status: 'الحالة',
    statuses: {
      booked: 'محجوز',
      confirmed: 'مؤكد',
      arrived: 'في العيادة',
      in_consultation: 'مع الطبيب',
      done: 'انتهى',
      no_show: 'لم يحضر',
      cancelled: 'ملغي',
    } as Record<string, string>,
    none: '—',
    myRecords: 'سجلّي الطبي',
    prescriptions: 'الروشتات',
    documents: 'المستندات',
    medicines: 'الأدوية',
    labTests: 'تحاليل / أشعة',
    view: 'عرض',
    noRecords: 'لا توجد سجلات بعد',
  },
  en: {
    title: 'Clinic Status',
    nowServing: 'Now serving number',
    waiting: 'waiting',
    onTime: 'Clinic is on time',
    behind: (m: number) => `Clinic is running ~${m} min behind`,
    yourTurn: 'Your expected time',
    peopleAhead: (n: number) => `${n} ahead of you`,
    position: 'Your number',
    status: 'Status',
    statuses: {
      booked: 'Booked',
      confirmed: 'Confirmed',
      arrived: 'Checked in',
      in_consultation: 'With doctor',
      done: 'Done',
      no_show: 'No show',
      cancelled: 'Cancelled',
    } as Record<string, string>,
    none: '—',
    myRecords: 'My records',
    prescriptions: 'Prescriptions',
    documents: 'Documents',
    medicines: 'Medicines',
    labTests: 'Lab / imaging tests',
    view: 'View',
    noRecords: 'No records yet',
  },
};

export const dir = (lang: Lang) => (lang === 'ar' ? 'rtl' : 'ltr');

/** 12-hour time with AM/PM (not 24-hour). Arabic uses Egyptian numerals + ص/م. */
export const fmtTime = (iso: string | null, lang: Lang) =>
  iso
    ? new Date(iso).toLocaleTimeString(lang === 'ar' ? 'ar-EG' : 'en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      })
    : '—';
