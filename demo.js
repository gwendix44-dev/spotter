// Mode démonstration (?demo) : données fictives, pour présenter l'appli sans attendre un relevé.
window.DEMO = location.search.includes('demo') && (() => {
  const t = Math.round(Date.now() / 1000);
  const p = (apt, status, reg, type, airline, place, min, flags = {}) =>
    ({ apt, status, reg, type, airline, place, seen: t - min * 60, hex: '000000', call: '', ...flags });
  return {
    updated: t - 240,
    airports: [['LFPB','Le Bourget'],['LFPG','Paris-CDG'],['LFRS','Nantes'],['LSZH','Zurich'],['EGLL','Londres-Heathrow']].map(([code, name]) => ({ code, name })),
    planes: [
      p('LFPB','sol','A7-XAA','A346','Flotte d’État (exemple)','',4,{ladd:true}),
      p('LFPB','sol','F-XBBB','A400','Armée de l’air','',6,{mil:true}),
      p('LFPB','sol','M-XKYL','GLF6','Aviation privée','',11,{new:true}),
      p('LFPB','sol','9H-XVJ','CL35','VistaJet','',14),
      p('LFPB','sol','OE-XLX','F2TH','Aviation privée','',27),
      p('LFPB','sol','HZ-XSK','B738','Flotte d’État (exemple)','',52,{ladd:true}),
      p('LFPB','arrivee','HB-XJQ','PC24','Aviation privée','Genève',5),
      p('LFPB','depart','D-XBIZ','E55P','Aviation privée','Munich',8),
      p('LFPG','arrivee','F-XCCC','A320','Air France','Berlin',3),
      p('LSZH','sol','HB-XME','A343','Edelweiss Air','',9),
    ],
  };
})();
