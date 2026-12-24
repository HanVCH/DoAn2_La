// 34 provincial-level units under Resolution 202/2025/QH15.
// Sort by the locality name, excluding the administrative prefix "TP.".
export const provinceNames = Object.freeze([
  'An Giang', 'Bắc Ninh', 'Cà Mau', 'Cao Bằng', 'Cần Thơ', 'Đà Nẵng', 'Đắk Lắk',
  'Điện Biên', 'Đồng Nai', 'Đồng Tháp', 'Gia Lai', 'Hà Nội', 'Hà Tĩnh', 'Hải Phòng',
  'Hồ Chí Minh', 'Huế', 'Hưng Yên', 'Khánh Hòa', 'Lai Châu', 'Lâm Đồng', 'Lạng Sơn',
  'Lào Cai', 'Nghệ An', 'Ninh Bình', 'Phú Thọ', 'Quảng Ngãi', 'Quảng Ninh', 'Quảng Trị',
  'Sơn La', 'Tây Ninh', 'Thái Nguyên', 'Thanh Hóa', 'Tuyên Quang', 'Vĩnh Long',
].sort(new Intl.Collator('vi').compare));

// Display saved profiles with former province names using their current locality.
const merged = {
  'Hà Giang': 'Tuyên Quang', 'Yên Bái': 'Lào Cai', 'Bắc Kạn': 'Thái Nguyên',
  'Vĩnh Phúc': 'Phú Thọ', 'Hòa Bình': 'Phú Thọ', 'Bắc Giang': 'Bắc Ninh',
  'Thái Bình': 'Hưng Yên', 'Hải Dương': 'Hải Phòng', 'Hà Nam': 'Ninh Bình',
  'Nam Định': 'Ninh Bình', 'Quảng Bình': 'Quảng Trị', 'Quảng Nam': 'Đà Nẵng',
  'Kon Tum': 'Quảng Ngãi', 'Bình Định': 'Gia Lai', 'Ninh Thuận': 'Khánh Hòa',
  'Đắk Nông': 'Lâm Đồng', 'Bình Thuận': 'Lâm Đồng', 'Phú Yên': 'Đắk Lắk',
  'Bà Rịa - Vũng Tàu': 'Hồ Chí Minh', 'Bình Dương': 'Hồ Chí Minh',
  'Bình Phước': 'Đồng Nai', 'Long An': 'Tây Ninh', 'Tiền Giang': 'Đồng Tháp',
  'Bến Tre': 'Vĩnh Long', 'Trà Vinh': 'Vĩnh Long', 'Hậu Giang': 'Cần Thơ',
  'Sóc Trăng': 'Cần Thơ', 'Bạc Liêu': 'Cà Mau', 'Kiên Giang': 'An Giang',
  'Thừa Thiên Huế': 'Huế', 'TPHCM': 'Hồ Chí Minh', 'HCM': 'Hồ Chí Minh',
};
export function normalizeProvince(value) {
  if (typeof value !== 'string') return '';
  const name = value.normalize('NFC').trim().replace(/^(?:tỉnh|thành phố|tp\.?)\s+/iu, '')
    .replace(/\s*[-–]\s*/g, ' - ');
  const match = [...provinceNames, ...Object.keys(merged)].find(item => item.toLocaleLowerCase('vi') === name.toLocaleLowerCase('vi'));
  return match ? merged[match] || match : '';
}
