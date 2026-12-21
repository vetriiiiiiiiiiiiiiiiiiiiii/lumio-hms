import { privateAddress } from './abdm.service';
import { viewerLink } from '../interop/dicomweb';

describe('HIU push address guard', () => {
  it.each(['10.0.0.5', '127.0.0.1', '0.0.0.0', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1'])('blocks %s', (ip) => {
    expect(privateAddress(ip)).toBe(true);
  });
  it.each(['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '13.235.1.1'])('allows %s', (ip) => {
    expect(privateAddress(ip)).toBe(false);
  });
});

describe('PACS viewer links', () => {
  it('fills study, accession and patient placeholders, encoded', () => {
    expect(viewerLink('https://v.example/viewer?StudyInstanceUIDs={studyUid}&acc={accession}&pid={patientId}', { studyUid: '1.2.3', accession: 'RAD/1 2', patientId: 'LUM-P-000001' }))
      .toBe('https://v.example/viewer?StudyInstanceUIDs=1.2.3&acc=RAD%2F1%202&pid=LUM-P-000001');
    expect(viewerLink(undefined, { studyUid: '1.2.3' })).toBeNull();
  });
});
