import { db, collection, addDoc, getDocs, deleteDoc, doc, query, where, orderBy, serverTimestamp } from '../firebase';
import * as XLSX from 'xlsx';

/**
 * Save a history record to Firestore
 * @param {Object} user - Firebase auth user
 * @param {string} type - Record type: 'intake', 'scan', 'lung_test', 'eye_test'
 * @param {Object} data - The data to save
 */
export async function saveHistory(user, type, data) {
  if (!user) return null;
  
  try {
    const docRef = await addDoc(collection(db, 'history'), {
      userId: user.uid,
      type,
      data,
      timestamp: serverTimestamp(),
      createdAt: new Date().toISOString()
    });
    return docRef.id;
  } catch (error) {
    console.error('Firestore save error:', error);
    return null;
  }
}

/**
 * Fetch history records from Firestore
 * @param {Object} user - Firebase auth user
 * @param {string|null} type - Optional filter by type
 * @returns {Array} Array of history records
 */
export async function fetchHistory(user, type = null) {
  if (!user) return [];
  
  try {
    let q;
    if (type) {
      q = query(
        collection(db, 'history'),
        where('userId', '==', user.uid),
        where('type', '==', type),
        orderBy('createdAt', 'desc')
      );
    } else {
      q = query(
        collection(db, 'history'),
        where('userId', '==', user.uid),
        orderBy('createdAt', 'desc')
      );
    }

    const snapshot = await getDocs(q);
    return snapshot.docs.map(d => ({
      id: d.id,
      ...d.data(),
      // Use createdAt string as fallback if serverTimestamp hasn't resolved
      timestamp: d.data().createdAt || new Date().toISOString()
    }));
  } catch (error) {
    // Fallback if Firestore composite index hasn't been created yet
    if (error.code === 'failed-precondition') {
      try {
        const fallbackQuery = query(
          collection(db, 'history'),
          where('userId', '==', user.uid)
        );
        const snapshot = await getDocs(fallbackQuery);
        return snapshot.docs
          .map(d => ({
            id: d.id,
            ...d.data(),
            timestamp: d.data().createdAt || new Date().toISOString()
          }))
          .filter(item => !type || item.type === type)
          .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
      } catch (fallbackError) {
        console.error('Firestore fallback fetch error:', fallbackError);
        return [];
      }
    }
    console.error('Firestore fetch error:', error);
    return [];
  }
}

/**
 * Delete a history record from Firestore
 * @param {string} recordId - Firestore document ID
 */
export async function deleteHistoryItem(recordId) {
  try {
    await deleteDoc(doc(db, 'history', recordId));
    return true;
  } catch (error) {
    console.error('Firestore delete error:', error);
    return false;
  }
}

/**
 * Export history records to Excel (.xlsx) file
 * @param {Array} records - Array of history records to export
 * @param {string} filename - Name for the downloaded file
 */
export function exportToExcel(records, filename = 'HealthGuard_Data') {
  if (!records || records.length === 0) {
    alert('No records to export.');
    return;
  }

  // Flatten records into rows for Excel
  const rows = records.map((record, index) => {
    const base = {
      '#': index + 1,
      'Type': record.type?.toUpperCase() || 'N/A',
      'Date': record.timestamp 
        ? new Date(record.timestamp).toLocaleDateString('en-US', { 
            year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' 
          }) 
        : 'N/A',
    };

    const data = record.data || {};

    // Type-specific columns
    if (record.type === 'intake') {
      return {
        ...base,
        'Patient Name': data.vitals?.name || 'N/A',
        'Age': data.vitals?.age || '',
        'Sex': data.vitals?.sex || '',
        'Blood Pressure': data.vitals?.sysBP && data.vitals?.diaBP 
          ? `${data.vitals.sysBP}/${data.vitals.diaBP} mmHg` : '',
        'Blood Sugar': data.vitals?.sugar ? `${data.vitals.sugar} mg/dL` : '',
        'BMI': data.bmi || '',
        'Smoking': data.vitals?.smoking || '',
        'Symptoms': data.vitals?.symptoms || '',
        'Risk Score': data.aiResult?.riskScore ? `${data.aiResult.riskScore}%` : '',
      };
    } else if (record.type === 'scan') {
      return {
        ...base,
        'Scan Type': data.type || '',
        'Findings': data.findings || '',
        'Status': data.status || '',
        'Confidence': data.confidence ? `${data.confidence}%` : '',
        'Protocols': (data.protocols || []).join('; '),
      };
    } else if (record.type === 'lung_test') {
      return {
        ...base,
        'Patient Name': data.patientName || '',
        'Patient Age': data.patientAge || '',
        'Breath Hold (sec)': data.time || '',
        'Lung Age': data.lungAge || '',
        'Wellness Index': data.wellness ? `${data.wellness}%` : '',
        'Rating': data.rating || '',
      };
    } else if (record.type === 'eye_test') {
      return {
        ...base,
        'Visual Acuity': data.acuity || '',
        'Sharpness Score': data.score ? `${data.score}%` : '',
      };
    }

    // Fallback for unknown types
    return {
      ...base,
      'Data': JSON.stringify(data).substring(0, 200),
    };
  });

  // Create workbook
  const worksheet = XLSX.utils.json_to_sheet(rows);
  
  // Auto-size columns
  const colWidths = Object.keys(rows[0] || {}).map(key => ({
    wch: Math.max(key.length, ...rows.map(r => String(r[key] || '').length)).toString().length + 4
  }));
  worksheet['!cols'] = colWidths;

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Health Records');

  // Download
  const dateStr = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(workbook, `${filename}_${dateStr}.xlsx`);
}
