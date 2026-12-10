!define AIRS_PDF_PROGID "AirsOdes.PDF"
!define AIRS_CAPABILITIES "Software\AirsOdes\Capabilities"

!macro customInstall
  WriteRegStr SHCTX "Software\Classes\${AIRS_PDF_PROGID}" "" "PDF Document"
  WriteRegStr SHCTX "Software\Classes\${AIRS_PDF_PROGID}\DefaultIcon" "" "$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\",0"
  WriteRegStr SHCTX "Software\Classes\${AIRS_PDF_PROGID}\shell\open\command" "" "$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" $\"%1$\""
  WriteRegNone SHCTX "Software\Classes\.pdf\OpenWithProgids" "${AIRS_PDF_PROGID}"
  WriteRegStr SHCTX "${AIRS_CAPABILITIES}" "ApplicationName" "Airs & Odes"
  WriteRegStr SHCTX "${AIRS_CAPABILITIES}" "ApplicationDescription" "A local PDF reader"
  WriteRegStr SHCTX "${AIRS_CAPABILITIES}\FileAssociations" ".pdf" "${AIRS_PDF_PROGID}"
  WriteRegStr SHCTX "Software\RegisteredApplications" "Airs & Odes" "${AIRS_CAPABILITIES}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  DeleteRegValue SHCTX "Software\RegisteredApplications" "Airs & Odes"
  DeleteRegKey SHCTX "${AIRS_CAPABILITIES}"
  DeleteRegKey /ifempty SHCTX "Software\AirsOdes"
  DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids" "${AIRS_PDF_PROGID}"
  DeleteRegKey SHCTX "Software\Classes\${AIRS_PDF_PROGID}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
