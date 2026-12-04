"""Private-pipe driver smoke: real HTTP, no FE/browser mocks, no persisted auth data.

Not a browser acceptance claim. Replace this process with the FE Playwright driver
using the identical stdin/stdout protocol documented in backend/README.md.
"""
import datetime as dt
import json
import sys
import urllib.error
import urllib.request


def main():
    session = json.loads(sys.stdin.readline())
    assert session['protocol'] == 1
    tokens = {}
    sequence = 0

    def api(method, path, body=None, role='PATIENT', status=200, code=None):
        headers = {'Content-Type': 'application/json'}
        if role in tokens:
            headers['Authorization'] = 'Bearer ' + tokens[role]
        request = urllib.request.Request(session['baseUrl'] + '/api/v1' + path,
                                         data=None if body is None else json.dumps(body).encode(),
                                         headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=15) as response:
                actual, raw = response.status, response.read()
        except urllib.error.HTTPError as error:
            actual, raw = error.code, error.read()
        payload = json.loads(raw) if raw else {}
        assert actual == status, f'HTTP {method} {path}: expected {status}, got {actual}'
        if code:
            assert payload.get('code') == code, 'Unexpected sanitized business error'
        return payload.get('data')

    def login():
        for role, account in session['accounts'].items():
            tokens[role] = api('POST', '/auth/login', account, role=None)['accessToken']

    def control(op, **arguments):
        nonlocal sequence
        sequence += 1
        frame_id = str(sequence)
        print(json.dumps({'id': frame_id, 'op': op, **arguments}), flush=True)
        reply = json.loads(sys.stdin.readline())
        assert reply['id'] == frame_id and reply['ok'], 'Private driver command failed'
        return reply['data']

    def checkout(slot, key, status=201):
        return api('POST', '/appointment-checkouts', {
            **session['slots'][slot], 'medicalServiceId': session['medicalServiceId'],
            'requestKey': key, 'reason': 'Synthetic final acceptance',
            'expectedPriceVnd': '300000', 'expectedDepositVnd': '50000'}, status=status)

    def transfer(checkout, reference, amount='50000'):
        return control('transfer', appointmentId=checkout['appointmentId'], reference=reference, amountVnd=amount)

    login()
    first = checkout(0, 'harness-exact')
    assert len(first) == 16
    state = transfer(first, 'synthetic-exact')
    assert state['paymentStatus'] == 'PAID' and state['appointmentStatus'] == 'PENDING' and state['appliedCount'] == 1
    assert len(api('GET', '/payments/' + state['paymentId'])) == 17
    control('await', appointmentId=first['appointmentId'], paymentStatus='PAID', appointmentStatus='PENDING')
    duplicate = transfer(first, 'synthetic-exact')
    assert len(duplicate['receiptIds']) == 1
    extra = transfer(first, 'synthetic-extra', '7')
    assert extra['paymentStatus'] == 'PAID' and extra['reviewCount'] == 1
    receipt = extra['receiptIds'][-1]
    assert len(api('GET', '/receipts/' + receipt)) == 10
    eligibility = api('GET', '/receipts/' + receipt + '/refund-eligibility', role='ADMIN')
    assert len(eligibility) == 8 and eligibility['refundableVnd'] == '7'
    api('GET', '/receipts/' + receipt + '/refund-eligibility', role='DOCTOR', status=403)
    refund = api('POST', '/receipts/' + receipt + '/refunds', {'amountVnd': '7', 'reason': 'OVERPAYMENT', 'requestKey': 'harness-extra-refund'}, role='ADMIN', status=201)
    base = '/refunds/' + refund['id']
    api('POST', base + '/approval', {'expectedVersion': 0}, role='ADMIN')
    api('POST', base + '/review', {'expectedVersion': 1, 'reason': 'TRANSFER_RESULT_UNKNOWN'}, role='ADMIN')
    completion = {'expectedVersion': 2, 'requestKey': 'harness-completion', 'transferReference': 'synthetic-externally-verified'}
    completed = api('POST', base + '/completion', completion, role='ADMIN')
    assert completed == api('POST', base + '/completion', completion, role='ADMIN')
    assert api('GET', '/receipts/' + receipt + '/refund-eligibility', role='ADMIN')['refundableVnd'] == '0'
    preview = api('GET', '/appointments/' + first['appointmentId'] + '/cancellation-preview')
    api('POST', '/appointments/' + first['appointmentId'] + '/cancellation', {
        'expectedVersion': preview['appointmentVersion'], 'reason': 'Synthetic cancellation',
        'cancellationType': 'PATIENT_REQUEST', 'expectedRefundAmountVnd': preview['refundAmountVnd'],
        'expectedRetainedAmountVnd': preview['retainedAmountVnd']})
    api('POST', '/appointments/' + first['appointmentId'] + '/bill', {'requestKey': 'harness-cancel-bill'}, role='RECEPTIONIST', status=201)
    bill = api('POST', '/appointments/' + first['appointmentId'] + '/bill/issuance', {'expectedVersion': 0}, role='RECEPTIONIST')
    assert bill['amountVnd'] == '0' and bill['settlementStatus'] == 'PAID'

    late = checkout(1, 'harness-late')
    control('prepare', appointmentId=late['appointmentId'])
    control('gate', enabled=False)
    clock = control('advance', seconds=601)['serverNow']
    state = transfer(late, 'synthetic-late')
    assert state['paymentStatus'] == 'PENDING' and state['appointmentStatus'] == 'CANCELLED' and state['reviewCount'] == 1
    checkout(2, 'harness-disabled', status=503)
    api('GET', '/payment-reconciliation', role='ADMIN')
    control('gate', enabled=True)

    wrong = checkout(2, 'harness-wrong')
    transfer(wrong, 'synthetic-partial-one', '25000')
    state = transfer(wrong, 'synthetic-partial-two', '25000')
    assert state['paymentStatus'] == 'PENDING' and state['reviewCount'] == 2
    assert transfer(wrong, 'synthetic-exact-after-partials')['paymentStatus'] == 'PAID'
    assert transfer(wrong, 'synthetic-extra-after-paid', '1')['paymentStatus'] == 'PAID'

    clinical = checkout(3, 'harness-clinical')
    transfer(clinical, 'synthetic-clinical-deposit')
    appointment = api('GET', '/appointments/' + clinical['appointmentId'], role='RECEPTIONIST')
    api('POST', '/appointments/' + clinical['appointmentId'] + '/confirmation', {'expectedVersion': appointment['version']}, role='RECEPTIONIST')
    target = dt.datetime.fromisoformat(clinical['startAt'].replace('Z', '+00:00')) - dt.timedelta(minutes=5)
    current = dt.datetime.fromisoformat(clock.replace('Z', '+00:00'))
    control('advance', seconds=int((target - current).total_seconds()))
    login()  # Advancing the QA clock can expire earlier JWTs; never persist them.
    appointment = api('GET', '/appointments/' + clinical['appointmentId'], role='RECEPTIONIST')
    api('POST', '/appointments/' + clinical['appointmentId'] + '/check-in', {'expectedVersion': appointment['version']}, role='RECEPTIONIST')
    record = api('POST', '/medical-records', {'appointmentId': clinical['appointmentId']}, role='DOCTOR', status=201)
    record = api('PATCH', '/medical-records/' + record['id'], {'expectedVersion': record['version'], 'symptoms': 'Synthetic', 'diagnosis': 'Synthetic', 'conclusion': 'Synthetic'}, role='DOCTOR')
    api('POST', '/medical-records/' + record['id'] + '/completion', {'expectedVersion': record['version']}, role='DOCTOR')
    bill = api('POST', '/appointments/' + clinical['appointmentId'] + '/bill', {'requestKey': 'harness-service-bill'}, role='RECEPTIONIST', status=201)
    bill = api('POST', '/appointments/' + clinical['appointmentId'] + '/bill/issuance', {'expectedVersion': bill['version']}, role='RECEPTIONIST')
    assert bill['allocatedVnd'] == '50000' and bill['outstandingVnd'] == '250000'
    payment = {'amountVnd': '250000', 'method': 'CASH', 'requestKey': 'harness-cash', 'expectedVersion': bill['version']}
    paid = api('POST', '/bills/' + bill['id'] + '/receipts', payment, role='RECEPTIONIST', status=201)
    assert paid == api('POST', '/bills/' + bill['id'] + '/receipts', payment, role='RECEPTIONIST')
    assert api('GET', '/bills/' + bill['id'], role='ADMIN')['settlementStatus'] == 'PAID'
    api('GET', '/reports/financial', role='ADMIN')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Never dump frames, authentication responses or clinical data into QA logs.
        sys.exit(1)
