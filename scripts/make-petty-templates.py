"""Makes the petty cash upload templates (Andy, 2026-12-23, 5A): one per book, in ADIA navy and gold.
Run from the repo root: python3 scripts/make-petty-templates.py"""
from openpyxl import Workbook
from openpyxl.drawing.image import Image
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.datavalidation import DataValidation

NAVY, GOLD, CREAM, INK = '14284B', 'D4A017', 'FBF6E6', '7A5A00'
COLUMNS = ['Date', 'Requested by', 'Category', 'Description', 'Quantity', 'Unit price (KES)', 'Paid to', 'Payment code']
WIDTHS = [14, 24, 24, 40, 11, 17, 24, 17]
BOOKS = {
    'adia': ('ADIA Training Centre', 'public/org/adia-crest.png',
             ['Training materials', 'Office & supplies', 'Staff Payments', 'Transport', 'Repairs & maintenance', 'Utilities', 'Other'],
             ['Transport', 'Fare to Industrial Area for supplies', 2, 300, 'Matatu', '']),
    'church': ('Freedom Church', 'public/org/church-logo.png',
               ['Ministry & programmes', 'Hospitality', 'Staff Payments', 'Office & supplies', 'Other'],
               ['Hospitality', 'Tea and snacks for visitors', 1, 1500, 'Naivas', '']),
    'hope': ('Freedom Hope Center', 'public/org/hope-centre-logo.png',
             ["Children's needs", 'Programmes & activities', 'Staff Payments', 'Office & supplies', 'Other'],
             ["Children's needs", 'Exercise books', 20, 50, 'Text Book Centre', '']),
}
thin = Side(style='thin', color='D9D9D9')
box = Border(left=thin, right=thin, top=thin, bottom=thin)

for key, (org, logo, cats, sample) in BOOKS.items():
    wb = Workbook()
    ws = wb.active
    ws.title = 'Requisitions'
    ws.sheet_view.showGridLines = False
    for i, w in enumerate(WIDTHS):
        ws.column_dimensions[chr(65 + i)].width = w
    # Title band with the logo.
    for r in (1, 2, 3):
        ws.row_dimensions[r].height = 22
        for c in range(1, 9):
            ws.cell(r, c).fill = PatternFill('solid', fgColor=NAVY)
    img = Image(logo)
    scale = 62 / img.height
    img.height, img.width = 62, int(img.width * scale)
    ws.add_image(img, 'A1')
    ws['B1'] = org
    ws['B1'].font = Font(name='Calibri', size=16, bold=True, color='FFFFFF')
    ws['B2'] = 'Petty cash requisitions · upload template'
    ws['B2'].font = Font(size=11, color=GOLD, bold=True)
    ws['B3'] = 'One line per item. Lines next to each other with the same date, requester, category and payee become one requisition.'
    ws['B3'].font = Font(size=9, italic=True, color='FFFFFF')
    for c in range(1, 9):
        ws.cell(4, c).fill = PatternFill('solid', fgColor=GOLD)
    ws.row_dimensions[4].height = 4
    # Headings.
    for i, name in enumerate(COLUMNS, start=1):
        cell = ws.cell(5, i, name)
        cell.font = Font(bold=True, color='FFFFFF')
        cell.fill = PatternFill('solid', fgColor=NAVY)
        cell.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
        cell.border = box
    ws.row_dimensions[5].height = 30
    # The example line: skipped on upload because its description starts with "Example".
    cat, desc, qty, price, paid, code = sample
    ex = ['04/12/2026', 'Your name', cat, f'Example: {desc}', qty, price, paid, code]
    for i, v in enumerate(ex, start=1):
        cell = ws.cell(6, i, v if v != '' else None)
        cell.font = Font(italic=True, color=INK)
        cell.fill = PatternFill('solid', fgColor=CREAM)
        cell.border = box
    # Empty lines ready to fill.
    for r in range(7, 207):
        for i in range(1, 9):
            cell = ws.cell(r, i)
            cell.border = box
            if i == 1:
                cell.number_format = 'dd/mm/yyyy'
            if i in (5,):
                cell.number_format = '0.##'
            if i == 6:
                cell.number_format = '#,##0.00'
        ws.cell(r, 9).value = None
    # Amount = quantity x unit price, shown to the right as a check (not read on upload).
    ws.cell(5, 9, 'Amount (KES)').font = Font(bold=True, color=NAVY)
    ws.column_dimensions['I'].width = 15
    for r in range(6, 207):
        ws.cell(r, 9, f'=IF(AND(E{r}<>"",F{r}<>""),E{r}*F{r},"")').number_format = '#,##0.00'
        ws.cell(r, 9).font = Font(color='808080')
    # Dropdowns and checks.
    lists = wb.create_sheet('Lists')
    for i, c in enumerate(cats, start=1):
        lists.cell(i, 1, c)
    lists.sheet_state = 'hidden'
    dv = DataValidation(type='list', formula1=f'=Lists!$A$1:$A${len(cats)}', allow_blank=True,
                        error='Choose a category from the list.', errorTitle='Category', showErrorMessage=True)
    dv.add('C6:C206')
    ws.add_data_validation(dv)
    num = DataValidation(type='decimal', operator='greaterThan', formula1='0', allow_blank=True,
                         error='Type a number above 0.', errorTitle='Number', showErrorMessage=True)
    num.add('E6:F206')
    ws.add_data_validation(num)
    when = DataValidation(type='date', operator='greaterThan', formula1='45658', allow_blank=True,
                          error='Type a date such as 04/12/2026.', errorTitle='Date', showErrorMessage=True)
    when.add('A7:A206')
    ws.add_data_validation(when)
    ws.freeze_panes = 'A6'
    ws.print_title_rows = '5:5'
    ws.page_setup.orientation = 'landscape'
    ws.page_setup.fitToWidth = 1
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.fitToHeight = 0
    ws.oddFooter.center.text = 'Powered by Insight-IQ'

    # How to fill.
    how = wb.create_sheet('How to fill', 1)
    how.sheet_view.showGridLines = False
    how.column_dimensions['A'].width = 22
    how.column_dimensions['B'].width = 90
    how['A1'] = f'{org} · How to fill the petty cash template'
    how['A1'].font = Font(size=14, bold=True, color=NAVY)
    rows = [
        ('Date', 'The day the money is needed or was spent, such as 04/12/2026. It decides the month the requisition counts in. Leave it empty for today.'),
        ('Requested by', 'Your own name as it is in Insight-IQ. Only Andrew Guya or Doreen can upload requests for other people.'),
        ('Category', 'Pick from the list: ' + ', '.join(cats) + '. For "Other", the description says what it is for.'),
        ('Description', 'What the money is for, one item per line, such as "Printing paper, A4 ream".'),
        ('Quantity', 'How many. Leave empty for 1.'),
        ('Unit price (KES)', 'The price of one, in shillings. Amount (KES) on the right works itself out.'),
        ('Paid to', 'Who will be (or was) paid. Optional.'),
        ('Payment code', 'The M-Pesa code (10 letters and numbers, such as SJK4H2XQ7P), if already paid. Optional.'),
        ('', ''),
        ('One requisition', 'Lines next to each other with the same date, requested by, category and paid to become one requisition with several items (up to 30). Leave an empty line to start a new one.'),
        ('Example line', 'The cream line that starts with "Example:" is left out when you upload. You can type over it or leave it.'),
        ('Uploading', 'Petty cash › New requisition › Upload from a file. Choose this Excel file (or a PDF of it). Check the preview, correct anything marked, then press Save.'),
        ('After saving', 'Each requisition waits for its three signatures, exactly like one typed in the app. Nothing is approved by uploading.'),
        ('PDF', 'A PDF of this template can be read too, but Excel is the most reliable. Always check the preview.'),
    ]
    for i, (a, b) in enumerate(rows, start=3):
        how.cell(i, 1, a).font = Font(bold=True, color=NAVY)
        how.cell(i, 2, b).alignment = Alignment(wrap_text=True, vertical='top')
        how.cell(i, 1).alignment = Alignment(vertical='top')
        how.row_dimensions[i].height = 32
        if a:
            how.cell(i, 1).fill = PatternFill('solid', fgColor=CREAM)
    how.cell(len(rows) + 4, 1, 'Powered by Insight-IQ').font = Font(size=9, color='808080')
    wb.active = 0
    wb.save(f'public/templates/petty-cash-requisitions-{key}.xlsx')
    print('saved', key)
